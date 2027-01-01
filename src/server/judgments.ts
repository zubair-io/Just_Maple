import { access, all, db, hash, id, one, requireThat, run, word } from './store'

db.exec(`CREATE TABLE IF NOT EXISTS judgments(
 id TEXT PRIMARY KEY, job TEXT, version TEXT, actor TEXT, verdict TEXT, reason TEXT, at INTEGER);
 CREATE INDEX IF NOT EXISTS byArtifact ON judgments(job,version)`)

function artifact(j: any, saved: boolean) {
  if (j.kind === 'changes') return null
  if (!['waiting', 'ready', 'partial', 'conflict', 'verified'].includes(j.state) || !j.usage) return null
  const receipt = JSON.parse(j.receipt)
  if (saved && (!receipt || j.state !== 'verified')) return null
  const body = saved ? j.receipt : j.kind === 'review' ? j.findings : j.detail
  if (!body) return null
  const version = hash(JSON.stringify([j.id, j.generation, saved, body, j.usage]))
  const history = all(
    `SELECT r.id,r.actor,p.name,r.verdict,r.reason,r.at FROM judgments r
    JOIN people p ON p.id=r.actor WHERE r.job=? AND r.version=? ORDER BY r.rowid`,
    j.id,
    version,
  )
  const review = history
    .slice()
    .reverse()
    .find((r) => ['changes', 'sound'].includes(r.verdict))
  const decision = history
    .slice()
    .reverse()
    .find((r) => ['accept', 'withdraw'].includes(r.verdict))
  const head = saved
    ? one('SELECT head FROM documents WHERE id=? AND space=?', receipt.doc, j.target)?.head
    : null
  return {
    version,
    history,
    review,
    accepted: decision?.verdict === 'accept',
    prior: history.at(-1)?.id ?? null,
    label: saved ? 'Checklist revision ' + receipt.version : j.kind === 'review' ? 'Conclusions' : 'Answer',
    historical: saved && head !== receipt.version,
  }
}

export function assessments(j: any) {
  const quality = artifact(j, false)
  const checked = artifact(j, true)
  return {
    quality,
    checked,
    detail:
      quality?.review && j.kind === 'review' ? j.detail.replace(' · conclusions unreviewed', '') : j.detail,
  }
}

export function judge(actor: string, b: any) {
  const scope = access(actor, b.scope, 'editor')
  requireThat(scope && scope.epoch === b.epoch, 'Audience changed. Check the Space before reviewing.', 409)
  const j = one(
    `SELECT * FROM jobs WHERE id=? AND scope=? AND NOT EXISTS(
    SELECT 1 FROM suppressed WHERE job=jobs.id)`,
    word(b.id),
    b.scope,
  )
  requireThat(j && access(actor, j.source) && (!j.target || access(actor, j.target)))
  const a = artifact(j, b.saved === true)
  requireThat(
    a && b.version === a.version && b.prior === a.prior,
    'Result or feedback changed. Review it again.',
    409,
  )
  const decision = ['accept', 'withdraw'].includes(b.verdict)
  if (decision) {
    requireThat(j.actor === actor, 'Only the requester can accept a result.')
    requireThat(
      b.verdict === 'withdraw' ? a.accepted : !a.accepted && !a.historical,
      'Check the current revision.',
      409,
    )
  } else requireThat(['sound', 'changes'].includes(b.verdict), 'Choose a review outcome.', 400)
  run(
    'INSERT INTO judgments VALUES(?,?,?,?,?,?,?)',
    id(),
    j.id,
    a.version,
    actor,
    b.verdict,
    decision ? null : word(b.reason, 1000),
    Date.now(),
  )
  return {}
}
