import { pendingDeadline } from './review-decisions'
import { access, all, db, hash, one, requireThat, run } from './store'
import { revision } from './revisions'

// Separate from the worker's patch. Only hashes and fresh destination anchors
// survive here, never source excerpts or a second copy of an approved item.
db.exec(`CREATE TABLE IF NOT EXISTS approval_checks(
 job TEXT PRIMARY KEY, binding TEXT, items TEXT, expires INTEGER);
 CREATE TABLE IF NOT EXISTS checklist_checks(
 job TEXT PRIMARY KEY, generation INTEGER, result TEXT);
 CREATE TABLE IF NOT EXISTS transfer_messages(message TEXT PRIMARY KEY,doc TEXT,version INTEGER);
 CREATE TABLE IF NOT EXISTS shared_edits(job TEXT PRIMARY KEY,handle TEXT UNIQUE);
 INSERT OR IGNORE INTO shared_edits SELECT id,lower(hex(randomblob(16))) FROM jobs WHERE state='conflict';
 CREATE TRIGGER IF NOT EXISTS open_shared_edit AFTER UPDATE OF state ON jobs
 WHEN NEW.state='conflict' AND OLD.state<>'conflict' BEGIN
 INSERT OR REPLACE INTO shared_edits VALUES(NEW.id,lower(hex(randomblob(16))));
 END;
 CREATE TRIGGER IF NOT EXISTS close_shared_edit AFTER UPDATE OF state ON jobs
 WHEN OLD.state='conflict' AND NEW.state<>'conflict' BEGIN
 DELETE FROM shared_edits WHERE job=NEW.id;
 END;`)

function binding(j: any) {
  const recipients = all('SELECT person,role FROM members WHERE space=? ORDER BY person', j.target)
  return hash(
    JSON.stringify([
      j.id,
      j.actor,
      j.generation,
      j.source,
      j.epoch,
      j.model,
      j.target,
      j.targetEpoch,
      j.doc,
      j.base,
      recipients,
    ]),
  )
}

export function recordApproval(j: any, choices: number[], items: any[]) {
  const findings = JSON.parse(j.findings)
  const selected = findings.filter((f: any) => choices.includes(f.anchor))
  requireThat(selected.length === choices.length && new Set(choices).size === choices.length)
  const expected = selected.map((f: any, i: number) => {
    requireThat(items[i]?.item === f.item)
    return { anchor: items[i].anchor, digest: hash(f.item) }
  })
  run(
    'INSERT INTO approval_checks VALUES(?,?,?,?)',
    j.id,
    binding(j),
    JSON.stringify(expected),
    pendingDeadline(j),
  )
}

export function approvedSelection(j: any) {
  const approved = one('SELECT * FROM approval_checks WHERE job=?', j.id)
  requireThat(
    approved && approved.expires > Date.now() && approved.binding === binding(j),
    'Approval changed or expired. Request a new review.',
    409,
  )
  const expected = JSON.parse(approved.items)
  const choices = JSON.parse(j.selected)
  requireThat(
    expected.length === choices.length &&
      expected.every(
        (e: any, i: number) => e.anchor === choices[i].anchor && e.digest === hash(choices[i].item),
      ),
    'Checklist differs from the approved selection.',
    409,
  )
  return expected as { anchor: string; digest: string }[]
}

export function prepareCheck(actor: string, job: string, base: number) {
  const j = one('SELECT * FROM jobs WHERE id=?', job)
  access(actor, j.target, 'editor')
  const expected = approvedSelection(j)
  const previous = base ? revision(actor, j.doc, base).body : ''
  return () => {
    const head = revision(actor, j.doc)
    const operation = one('SELECT doc,version FROM revisions WHERE operation=?', job)
    const prefix = base ? previous + '\n\n' : ''
    const lines = head.body.slice(prefix.length).split('\n')
    requireThat(
      head.space === j.target &&
        head.actor === actor &&
        head.version === base + 1 &&
        operation?.doc === j.doc &&
        operation.version === head.version &&
        head.body.startsWith(prefix) &&
        lines.length === expected.length &&
        lines.every(
          (line: string, i: number) =>
            line.startsWith('- [ ] ') && hash(line.slice(6)) === expected[i].digest,
        ),
      'Saved checklist failed verification',
      409,
    )
    const result = {
      verifier: 'checklist-v1',
      at: Date.now(),
      doc: j.doc,
      version: head.version,
      base,
      actor,
      requester: j.actor,
      count: expected.length,
      digest: hash(head.body),
    }
    run('INSERT INTO checklist_checks VALUES(?,?,?)', job, j.generation, JSON.stringify(result))
    return result
  }
}
