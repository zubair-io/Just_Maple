import { codeJobEvidence } from './coding-plugin'
import { db, event, hash, one, requireThat, run } from './store'

db.exec(`CREATE TABLE IF NOT EXISTS code_publications(
  job TEXT PRIMARY KEY, generation INTEGER NOT NULL, snapshot TEXT NOT NULL,
  digest TEXT NOT NULL, state TEXT NOT NULL, review TEXT, approval TEXT,
  lease TEXT, receipt TEXT, attempt TEXT, model TEXT,
  created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS code_publications_state ON code_publications(state,updated);`)
db.exec(`CREATE TABLE IF NOT EXISTS code_publication_reviews(
  job TEXT NOT NULL, digest TEXT NOT NULL, attempt TEXT NOT NULL,
  review TEXT NOT NULL, created INTEGER NOT NULL,
  PRIMARY KEY(job,digest), UNIQUE(attempt));`)
db.transaction(() => {
  const columns = db.query('PRAGMA table_info(code_publications)').all().map((column: any) => column.name)
  if (!columns.includes('attempt')) db.exec('ALTER TABLE code_publications ADD COLUMN attempt TEXT')
  if (!columns.includes('model')) db.exec('ALTER TABLE code_publications ADD COLUMN model TEXT')
}).immediate()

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
      requireThat(prior.generation === row.generation, 'Coding generation changed', 409)
      if (prior.digest === digest && prior.snapshot === snapshot) {
        requireThat(prior.state !== 'changes_requested',
          'Review findings produced no changed diff', 409)
        return { job, state: prior.state, digest }
      }
      requireThat(prior.state === 'changes_requested' &&
        one('SELECT COUNT(*) n FROM code_publication_reviews WHERE job=?', job).n < 3,
      'Review correction limit reached', 409)
      run(`UPDATE code_publications SET snapshot=?,digest=?,state='awaiting_review',
        review=NULL,approval=NULL,attempt=NULL,model=NULL,updated=? WHERE job=?`,
        snapshot, digest, Date.now(), job)
      event(actor, row.space, 'coding-publication')
      return { job, state: 'awaiting_review', digest }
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
  return { job, state: row.state, digest: row.digest,
    snapshot: JSON.parse(row.snapshot),
    review: row.review ? JSON.parse(row.review) : null,
    approval: row.approval ? JSON.parse(row.approval) : null,
    receipt: row.receipt ? JSON.parse(row.receipt) : null }
}

export function approveCodePublication(actor: string, job: string, digest: string) {
  return db.transaction(() => {
    const { publication, job: source } = reviewBasis(job)
    requireThat(actor === source.owner, 'Only the repository owner can approve a PR', 403)
    requireThat(digest === publication.digest, 'Coding evidence changed', 409)
    if (['approved','publishing','published'].includes(publication.state))
      return { state: publication.state, digest }
    const review = publication.review ? JSON.parse(publication.review) : null
    requireThat(publication.state === 'review_passed' && review?.decision === 'pass' &&
      review.digest === digest && review.attempt === publication.attempt &&
      one(`SELECT 1 FROM calls WHERE attempt=? AND kind='code-review'
        AND actual IS NOT NULL`, publication.attempt),
    'Independent review has not passed', 409)
    const approval = JSON.stringify({ actor, digest, at: Date.now() })
    run(`UPDATE code_publications SET state='approved',approval=?,updated=?
      WHERE job=? AND state='review_passed' AND digest=?`,
      approval, Date.now(), job, digest)
    event(actor, source.space, 'coding-publication')
    return { state: 'approved', digest }
  }).immediate()
}

export function reviewBasis(job: string) {
  const publication = one('SELECT * FROM code_publications WHERE job=?', job)
  requireThat(publication, 'Publication unavailable', 404)
  const source = one('SELECT * FROM code_jobs WHERE id=?', job)
  requireThat(source, 'Coding job unavailable', 404)
  const basis = current(source.actor, job)
  requireThat(publication.generation === source.generation &&
    publication.digest === basis.digest && publication.snapshot === basis.snapshot,
  'Coding evidence changed', 409)
  return { publication, job: source,
    evidence: codeJobEvidence(source.actor, source.space, job) }
}

export function codeReviewFeedback(job: string) {
  const row = one(`SELECT review FROM code_publications
    WHERE job=? AND state='changes_requested'`, job)
  if (!row?.review) return null
  const review = JSON.parse(row.review)
  return { summary: review.summary, findings: review.findings,
    diff_sha256: review.digest }
}
