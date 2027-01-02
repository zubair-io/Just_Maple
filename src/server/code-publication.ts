import { codeJobEvidence } from './coding-plugin'
import { db, event, hash, one, requireThat, run } from './store'

db.exec(`CREATE TABLE IF NOT EXISTS code_publications(
  job TEXT PRIMARY KEY, generation INTEGER NOT NULL, snapshot TEXT NOT NULL,
  digest TEXT NOT NULL, state TEXT NOT NULL, review TEXT, approval TEXT,
  lease TEXT, receipt TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS code_publications_state ON code_publications(state,updated);`)

function current(actor: string, job: string) {
  const row = one('SELECT * FROM code_jobs WHERE id=?', job)
  requireThat(row && (actor === row.actor || actor === row.owner),
    'Coding job unavailable', 404)
  const evidence = codeJobEvidence(actor, row.space, job)
  requireThat(row.state === 'ready_for_review' &&
    evidence.verification.state === 'completed' && evidence.tests.state === 'completed',
  'Coding job has no current passing checks', 409)
  const verified = evidence.verification.evidence
  const tested = evidence.tests.evidence
  requireThat(verified.base === tested.base &&
    verified.diff_sha256 === tested.diff_sha256 &&
    verified.files.length > 0,
  'Coding checks refer to different changes', 409)
  const snapshot = JSON.stringify({ job, generation: row.generation,
    repository: row.repository, source: row.source, owner: row.owner,
    actor: row.actor, space: row.space, epoch: row.epoch,
    base: verified.base, diff_sha256: verified.diff_sha256,
    files: verified.files, test: { runner: tested.runner, exit: tested.exit } })
  return { row, snapshot, digest: hash(snapshot) }
}

export function prepareCodePublication(actor: string, job: string) {
  return db.transaction(() => {
    const { row, snapshot, digest } = current(actor, job)
    const prior = one('SELECT * FROM code_publications WHERE job=?', job)
    if (prior) {
      requireThat(prior.generation === row.generation && prior.digest === digest &&
        prior.snapshot === snapshot, 'Coding evidence changed', 409)
      return { job, state: prior.state, digest }
    }
    const now = Date.now()
    run(`INSERT INTO code_publications(job,generation,snapshot,digest,state,created,updated)
      VALUES(?,?,?,?,'awaiting_review',?,?)`, job, row.generation, snapshot, digest, now, now)
    event(actor, row.space, 'coding-publication')
    return { job, state: 'awaiting_review', digest }
  }).immediate()
}

export function codePublication(actor: string, job: string) {
  const row = one('SELECT * FROM code_publications WHERE job=?', job)
  requireThat(row, 'Publication unavailable', 404)
  const basis = current(actor, job)
  requireThat(row.generation === basis.row.generation && row.digest === basis.digest,
    'Coding evidence changed', 409)
  return { job, state: row.state, digest: row.digest, review: row.review,
    approval: row.approval, receipt: row.receipt }
}
