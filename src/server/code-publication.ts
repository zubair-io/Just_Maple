import { codeJobEvidence } from './coding-plugin'
import { db, event, hash, id, one, Problem, requireThat, run } from './store'

db.exec(`CREATE TABLE IF NOT EXISTS code_publications(
  job TEXT PRIMARY KEY, generation INTEGER NOT NULL, snapshot TEXT NOT NULL,
  digest TEXT NOT NULL, state TEXT NOT NULL, review TEXT, approval TEXT,
  lease TEXT, receipt TEXT, attempt TEXT, model TEXT, deadline INTEGER,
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
  if (!columns.includes('deadline')) db.exec('ALTER TABLE code_publications ADD COLUMN deadline INTEGER')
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

function branch(value: unknown) {
  requireThat(typeof value === 'string' && value.length <= 100 &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
    !value.includes('//') && !value.includes('..') &&
    !value.endsWith('/') && !value.endsWith('.') &&
    !value.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock')),
  'Choose a GitHub base branch', 400)
  return value as string
}

export function approveCodePublication(actor: string, job: string, digest: string,
                                       baseBranch: string, title: string) {
  return db.transaction(() => {
    const { publication, job: source } = reviewBasis(job)
    requireThat(actor === source.owner, 'Only the repository owner can approve a PR', 403)
    requireThat(digest === publication.digest, 'Coding evidence changed', 409)
    const target = branch(baseBranch)
    requireThat(typeof title === 'string' && title.trim().length > 0 &&
      title.length <= 120 && !/[\x00-\x1f\x7f]/.test(title),
    'Choose a PR title', 400)
    const proposal = { actor, digest, base: target, title: title.trim(),
      head: 'just-maple/' + job,
      issue: /\(#([1-9][0-9]*)\)/.exec(title)?.[1] ??
        /\bissue\s+#([1-9][0-9]*)\b/i.exec(source.brief)?.[1] ?? null }
    if (['approved','publishing','published','blocked'].includes(publication.state) &&
        publication.approval) {
      const previous = JSON.parse(publication.approval || '{}')
      requireThat(Object.entries(proposal).every(([key, value]) =>
        key === 'issue' && previous.issue === undefined ? true : previous[key] === value),
      'PR approval changed', 409)
      if (publication.state === 'blocked') {
        requireThat(JSON.parse(publication.review || '{}').decision === 'pass',
          'Independent review has not passed', 409)
        run(`UPDATE code_publications SET state='approved',receipt=NULL,
          lease=NULL,deadline=NULL,updated=? WHERE job=? AND state='blocked'`,
          Date.now(), job)
        event(actor, source.space, 'coding-publication')
        return { state: 'approved', ...previous }
      }
      return { state: publication.state, ...previous }
    }
    const review = publication.review ? JSON.parse(publication.review) : null
    requireThat(publication.state === 'review_passed' && review?.decision === 'pass' &&
      review.digest === digest && review.attempt === publication.attempt &&
      one(`SELECT 1 FROM calls WHERE attempt=? AND kind='code-review'
        AND actual IS NOT NULL`, publication.attempt),
    'Independent review has not passed', 409)
    const approval = JSON.stringify({ ...proposal, at: Date.now() })
    run(`UPDATE code_publications SET state='approved',approval=?,updated=?
      WHERE job=? AND state='review_passed' AND digest=?`,
      approval, Date.now(), job, digest)
    event(actor, source.space, 'coding-publication')
    return { state: 'approved', ...proposal }
  }).immediate()
}

export function claimCodePublication(owner: string, device: string) {
  return db.transaction(() => {
    for (const row of db.query(`SELECT p.* FROM code_publications p
      JOIN code_jobs j ON j.id=p.job WHERE j.owner=? AND j.device=?
      AND p.state IN ('approved','publishing') ORDER BY p.updated,p.job LIMIT 10`)
      .all(owner, device) as any[]) {
      if (row.state === 'publishing' && row.deadline > Date.now()) continue
      try {
        const { job, publication } = reviewBasis(row.job)
        requireThat(job.owner === owner && job.device === device &&
          publication.digest === row.digest, 'Coding authority changed', 409)
        const lease = id(), deadline = Date.now() + 10 * 60_000
        run(`UPDATE code_publications SET state='publishing',lease=?,deadline=?,updated=?
          WHERE job=? AND digest=? AND state IN ('approved','publishing')`,
          lease, deadline, Date.now(), row.job, row.digest)
        event(job.actor, job.space, 'coding-publication')
        return { job: row.job, generation: row.generation, lease, deadline,
          snapshot: JSON.parse(row.snapshot), approval: JSON.parse(row.approval),
          root: one('SELECT root FROM code_sources WHERE id=?', job.source).root }
      } catch (error) {
        if (!(error instanceof Problem)) throw error
        stopPublication(row.job, 'stopped', 'Coding authority or evidence changed.')
      }
    }
    return null
  }).immediate()
}

function stopPublication(job: string, state: string, detail: string) {
  const source = one('SELECT actor,space FROM code_jobs WHERE id=?', job)
  run(`UPDATE code_publications SET state=?,receipt=?,lease=NULL,deadline=NULL,updated=?
    WHERE job=?`, state, JSON.stringify({ detail }), Date.now(), job)
  if (source) event(source.actor, source.space, 'coding-publication')
}

export function activeCodePublication(owner: string, device: string, input: any) {
  const row = one(`SELECT p.* FROM code_publications p JOIN code_jobs j ON j.id=p.job
    WHERE p.job=? AND j.owner=? AND j.device=?`, input?.job, owner, device)
  if (!row || row.state !== 'publishing' || row.generation !== input?.generation ||
      row.lease !== input?.lease || row.deadline <= Date.now()) return { active: false }
  try { reviewBasis(row.job) } catch { return { active: false } }
  return { active: true }
}

export function codePublicationReceipt(owner: string, device: string, input: any) {
  return db.transaction(() => {
    const row = one(`SELECT p.* FROM code_publications p JOIN code_jobs j ON j.id=p.job
      WHERE p.job=? AND j.owner=? AND j.device=?`, input?.job, owner, device)
    requireThat(row && row.generation === input?.generation &&
      row.lease === input?.lease, 'Publication lease changed', 409)
    const { job } = reviewBasis(row.job)
    const snapshot = JSON.parse(row.snapshot)
    const approval = JSON.parse(row.approval || '{}')
    requireThat(input?.outcome === 'published' || input?.outcome === 'blocked',
      'Invalid publication receipt', 400)
    let result: any
    if (input.outcome === 'published') {
      let url: URL | null = null
      try { if (typeof input.url === 'string') url = new URL(input.url) } catch { }
      const pieces = url?.pathname.split('/')
      requireThat(url?.protocol === 'https:' && url.hostname === 'github.com' &&
        !url.username && !url.password && !url.search && !url.hash &&
        pieces?.length === 5 && pieces[3] === 'pull' &&
        /^[1-9][0-9]*$/.test(pieces[4]) &&
        `${pieces[1]}/${pieces[2]}`.toLowerCase() === job.repository.toLowerCase() &&
        typeof input.commit === 'string' && /^[0-9a-f]{40}$/.test(input.commit) &&
        input.diff_sha256 === snapshot.diff_sha256 &&
        input.head === approval.head && input.base === approval.base,
      'Published PR does not match approved evidence', 400)
      result = { outcome: 'published', url: url!.href, commit: input.commit,
        diff_sha256: input.diff_sha256, head: input.head, base: input.base }
    } else {
      requireThat(typeof input.detail === 'string' && input.detail.length > 0 &&
        input.detail.length <= 500, 'Publication block needs a reason', 400)
      result = { outcome: 'blocked', detail: input.detail }
    }
    const receipt = JSON.stringify(result)
    if (row.state === 'published' || row.state === 'blocked') {
      requireThat(row.receipt === receipt, 'Publication receipt changed', 409)
      return { accepted: true, state: row.state }
    }
    requireThat(row.state === 'publishing' && row.deadline > Date.now(),
      'Publication lease expired', 409)
    run(`UPDATE code_publications SET state=?,receipt=?,updated=?
      WHERE job=? AND state='publishing' AND lease=?`,
      input.outcome, receipt, Date.now(), row.job, row.lease)
    event(job.actor, job.space, 'coding-publication')
    return { accepted: true, state: input.outcome }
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
