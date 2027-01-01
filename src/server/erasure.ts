import { access, all, db, event, hash, id, one, requireThat, run, word } from './store'

// The recovery tool inserts the same content-free records into a staged
// snapshot. Persistent triggers apply the same removals before any reads.
db.exec(`
CREATE TABLE IF NOT EXISTS erasures(
 kind TEXT,ref TEXT,version INTEGER,operation TEXT,PRIMARY KEY(kind,ref,version));
CREATE TABLE IF NOT EXISTS note_commands(actor TEXT, command TEXT, note TEXT,PRIMARY KEY(actor,command));
CREATE TRIGGER IF NOT EXISTS erase_content AFTER INSERT ON erasures BEGIN
 UPDATE commands SET hash=NULL,result='{}' WHERE
 (new.kind='message' AND json_extract(result,'$.message')=new.ref)
 OR (new.kind='job' AND json_extract(result,'$.job')=new.ref)
 OR (new.kind='revision' AND json_extract(result,'$.id')=new.ref AND json_extract(result,'$.version')=new.version)
 OR (new.kind='note' AND EXISTS(SELECT 1 FROM note_commands n WHERE n.note=new.ref AND n.actor=commands.actor AND n.command=commands.id));
 UPDATE messages SET text=NULL,answer=NULL,job=NULL,protected=NULL WHERE new.kind='message' AND id=new.ref;
 DELETE FROM transfer_messages WHERE new.kind='message' AND message=new.ref;
 UPDATE messages SET answer=NULL WHERE new.kind='revision' AND id IN
   (SELECT message FROM read_receipts WHERE document=new.ref AND revision=new.version);
 DELETE FROM read_receipts WHERE (new.kind='message' AND message=new.ref)
   OR (new.kind='revision' AND document=new.ref AND revision=new.version);
 DELETE FROM status_requests WHERE new.kind='message' AND message=new.ref;
 UPDATE revisions SET body=NULL WHERE new.kind='revision' AND doc=new.ref AND version=new.version;
 UPDATE notes SET body=NULL,version=version+1 WHERE new.kind='note' AND id=new.ref AND body IS NOT NULL;
 DELETE FROM note_history WHERE new.kind='note' AND note=new.ref;
 DELETE FROM note_history WHERE new.kind='history' AND note=new.ref AND version=new.version;
 UPDATE commands SET hash=NULL,result='{}' WHERE new.kind='history' AND EXISTS
 (SELECT 1 FROM note_commands n WHERE n.note=new.ref AND n.actor=commands.actor AND n.command=commands.id);
 INSERT OR IGNORE INTO suppressed SELECT new.ref WHERE new.kind='job';
 UPDATE jobs SET state='cancelled',generation=generation+1,prompt='',detail='Content removed',
    inputs='{}',usage=NULL,findings=NULL,selected=NULL,receipt=NULL,attempt=NULL
 WHERE new.kind='job' AND id=new.ref;
 DELETE FROM review_parts WHERE new.kind='job' AND job=new.ref;
 DELETE FROM judgments WHERE new.kind='job' AND job=new.ref;
 DELETE FROM approval_checks WHERE new.kind='job' AND job=new.ref;
 DELETE FROM checklist_checks WHERE new.kind='job' AND job=new.ref;
 UPDATE messages SET answer=NULL WHERE new.kind='job' AND job=new.ref;
END;`)

type Mark = { kind: string; ref: string; version: number }
export function plan(actor: string, input: any) {
  const scope = word(input.scope),
    ref = word(input.ref),
    version = input.version
  const s = access(actor, scope)
  requireThat(!s.archived && input.epoch === s.epoch, 'Check the current Space before removing content.', 409)
  const revision = input.kind === 'revision'
  requireThat(
    (revision && Number.isSafeInteger(version) && version > 0) || (input.kind === 'message' && version === 1),
    'Invalid selection',
    400,
  )
  const target = revision
    ? one(
        'SELECT r.body,d.head FROM revisions r JOIN documents d ON d.id=r.doc WHERE d.space=? AND r.doc=? AND r.version=?',
        scope,
        ref,
        version,
      )
    : one('SELECT text body,actor FROM messages WHERE scope=? AND id=?', scope, ref)
  requireThat(target?.body, 'Content no longer available', 404)
  requireThat(
    s.role === 'owner' || (!revision && target.actor === actor),
    'Only the author or Owner can remove this.',
    403,
  )

  const marks = new Map<string, Mark>()
  const add = (kind: string, key: string, v = 1) =>
    marks.set(JSON.stringify([kind, key, v]), { kind, ref: key, version: v })
  add(input.kind, ref, version)
  // Only the Owner can authorize removing separate records with identical
  // bodies. Never use substring matches to silently delete another document.
  if (s.role === 'owner') {
    for (const row of all('SELECT id FROM messages WHERE scope=? AND text=?', scope, target.body))
      add('message', row.id)
    for (const row of all(
      'SELECT doc,version FROM revisions JOIN documents ON id=doc WHERE space=? AND body=?',
      scope,
      target.body,
    ))
      add('revision', row.doc, row.version)
    for (const row of all('SELECT n.id FROM notes n WHERE n.scope=? AND n.body=?', scope, target.body))
      add('note', row.id)
    for (const h of all(
      'SELECT h.note,h.version FROM note_history h JOIN notes n ON h.note=n.id WHERE n.scope=? AND h.version<n.version AND h.body=? AND n.body<>?',
      scope,
      target.body,
      target.body,
    ))
      add('history', h.note, h.version)
  }
  const copies = marks.size - 1
  // Other people's independent records are never silently deleted. Count
  // remaining verbatim passages only inside this authorized audience.
  const unresolved = one(
    `SELECT count(*) n FROM (
    SELECT text body FROM messages WHERE scope=? AND id<>?
    UNION ALL SELECT body FROM revisions JOIN documents ON doc=id WHERE space=? AND NOT (doc=? AND version=?)
    UNION ALL SELECT body FROM notes WHERE scope=? AND (source IS NULL OR source<>?)
  ) WHERE instr(body,?) AND (body<>? OR ?<>'owner')`,
    scope,
    ref,
    scope,
    ref,
    version,
    scope,
    ref,
    target.body,
    target.body,
    s.role,
  ).n
  // Map iteration visits appended dependents. A stable key bounds cycles.
  for (const m of marks.values()) {
    if (m.kind === 'message') {
      const msg = one('SELECT job FROM messages WHERE id=?', m.ref)
      if (msg?.job) add('job', msg.job)
      for (const n of all('SELECT id FROM notes WHERE source=?', m.ref)) add('note', n.id)
    }
    if (m.kind === 'revision') {
      const op = one(
        'SELECT j.id FROM revisions r JOIN jobs j ON j.id=r.operation WHERE r.doc=? AND r.version=?',
        m.ref,
        m.version,
      )
      if (op) add('job', op.id)
      for (const j of all(
        `SELECT id FROM jobs WHERE source=? AND (
 (json_extract(inputs,'$.reply') IS NULL AND EXISTS(SELECT 1 FROM json_each(inputs,'$.docs') d WHERE json_extract(d.value,'$.id')=? AND json_extract(d.value,'$.head')=?))
 OR EXISTS(SELECT 1 FROM json_each(usage,'$.sources') d WHERE json_extract(d.value,'$.id')=? AND (json_extract(d.value,'$.version')=? OR (jobs.kind='changes' AND json_extract(d.value,'$.version')=?))))`,
        scope,
        m.ref,
        m.version,
        m.ref,
        m.version,
        m.version + 1,
      ))
        add('job', j.id)
    }
    if (m.kind !== 'revision' && m.kind !== 'history') {
      for (const e of all('SELECT job FROM evidence WHERE ref=?', m.ref)) add('job', e.job)
    }
    if (m.kind === 'job') {
      for (const j of all("SELECT id FROM jobs WHERE json_extract(inputs,'$.reply')=?", m.ref))
        add('job', j.id)
    }
  }
  const records = [...marks.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  const impact = { messages: 0, revisions: 0, decisions: 0, copies, unresolved }
  for (const m of records) {
    if (m.kind === 'message') impact.messages++
    if (m.kind === 'revision') impact.revisions++
    if (m.kind === 'note' || m.kind === 'history') impact.decisions++
  }
  return {
    records,
    impact,
    binding: hash(JSON.stringify([scope, s.epoch, s.role, target.head, impact, records])),
  }
}

export function apply(actor: string, input: any, binding: string, includeCopies = false) {
  return db
    .transaction(() => {
      const { records, impact, binding: expected } = plan(actor, input)
      requireThat(binding === expected, 'Impact changed. Review again.', 409)
      requireThat(!impact.copies || includeCopies === true, 'Confirm the identical copies first.', 409)
      const operation = id()
      const notify = new Set<string>([input.scope])
      for (const r of records) {
        if (r.kind === 'job') {
          const j = one('SELECT scope,target FROM jobs WHERE id=?', r.ref)
          if (j?.scope) notify.add(j.scope)
          if (j?.target) notify.add(j.target)
        }
        run('INSERT OR IGNORE INTO erasures VALUES(?,?,?,?)', r.kind, r.ref, r.version, operation)
      }
      run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', input.scope)
      for (const scope of notify) event(actor, scope, 'purge')
      return { operation, impact, state: 'removed' }
    })
    .immediate()
}
