import { reserveViewer } from './viewer'
import { hold, receipt } from './spending'
import { providerOwner } from './providers'
import { all, db, one, run, requireThat } from './store'

// A possibly local endpoint keeps its slot after an uncertain call. A public
// hosted provider uses no local model capacity, but still keeps its usage hold.
db.exec(`
CREATE TABLE IF NOT EXISTS allowances(scope TEXT PRIMARY KEY, ceiling INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS calls(
 attempt TEXT PRIMARY KEY,job TEXT,generation INTEGER,actor TEXT,payer TEXT,model TEXT,kind TEXT,
 started INTEGER,period TEXT,ceiling INTEGER,actual INTEGER,finished INTEGER,
 slot TEXT,cleared INTEGER,remote INTEGER NOT NULL DEFAULT 0,UNIQUE(job,generation));
CREATE UNIQUE INDEX IF NOT EXISTS singleSlot ON calls((1)) WHERE slot IS NOT NULL;
CREATE INDEX IF NOT EXISTS periodUsage ON calls(payer,period);
CREATE INDEX IF NOT EXISTS byGrant ON calls(kind,actor,payer);
`)
// Existing homes predate provider classification. Treat their calls as local.
db.transaction(() => {
  if (!all('PRAGMA table_info(calls)').some((column) => column.name === 'remote'))
    db.exec('ALTER TABLE calls ADD COLUMN remote INTEGER NOT NULL DEFAULT 0')
  if (!all('PRAGMA table_info(calls)').some((column) => column.name === 'credential_owner'))
    db.exec('ALTER TABLE calls ADD COLUMN credential_owner TEXT')
}).immediate()
const period = (now = Date.now()) => new Date(now).toISOString().slice(0, 10)
export function balance(scope: string, now = Date.now()) {
  const totals = one(
    `SELECT
 COALESCE(SUM(actual),0) actual,
 COALESCE(SUM(CASE WHEN actual IS NULL AND (finished IS NULL OR finished>?) THEN ceiling END),0) reserved,
 COALESCE(SUM(CASE WHEN actual IS NULL AND finished<=? THEN ceiling END),0) estimated
 FROM calls WHERE payer=? AND period=?`,
    now - 900000,
    now - 900000,
    scope,
    period(now),
  )
  return { ...totals, limit: one('SELECT ceiling FROM allowances WHERE scope=?', scope)?.ceiling ?? null }
}
export function measuredModels(scope: string) {
  return all(
    'SELECT model,SUM(actual) tokens FROM calls WHERE payer=? AND period=? AND actual IS NOT NULL GROUP BY model ORDER BY model',
    scope,
    period(),
  )
}
export function ownedUsage(actor: string) {
  return one(`SELECT COALESCE(SUM(actual),0) actual,
    COALESCE(SUM(CASE WHEN actual IS NULL THEN ceiling END),0) pending
    FROM calls WHERE credential_owner=? AND period=?`, actor, period())
}
export function slot() {
  return one('SELECT attempt,job,started,slot FROM calls WHERE slot IS NOT NULL')
}
export function reserve(j: any, attempt: string, payload: string, remote = false) {
  const ceiling = Buffer.byteLength(payload) + 512 + 4096
  db.transaction(() => {
    const now = Date.now()
    const b = balance(j.source, now)
    requireThat(
      b.limit === null || b.actual + b.estimated + b.reserved + ceiling <= b.limit,
      'Daily token allowance too low. This call requires a reservation of ' +
        ceiling +
        ' tokens. Ask the connection owner or retry after UTC midnight.',
      409,
    )
    requireThat(
      !slot() &&
        one(
          "SELECT 1 FROM jobs WHERE id=? AND attempt=? AND state='running' AND generation=?",
          j.id,
          attempt,
          j.generation,
        ),
      'Slot unavailable',
      409,
    )
    reserveViewer(j, attempt, now)
    hold(j.source, j.model, attempt, period(now), ceiling - 4096, 4096)
    run(
      `INSERT INTO calls(attempt,job,generation,actor,payer,model,kind,started,period,ceiling,slot,remote,credential_owner)
     VALUES(?,?,?,?,?,?,?,?,?,?,'busy',?,?)`,
      attempt,
      j.id,
      j.generation,
      j.actor,
      j.source,
      j.model,
      j.kind,
      now,
      period(now),
      ceiling,
      remote ? 1 : 0,
      providerOwner(j.source) || j.source,
    )
  }).immediate()
}
export function reserveCode(j: any, ordinal: number, model: string,
                            attempt: string, payload: string, remote = false) {
  const ceiling = Buffer.byteLength(payload) + 512 + 4096
  db.transaction(() => {
    const now = Date.now()
    requireThat(one(`SELECT 1 FROM code_jobs j JOIN code_agent_steps s ON s.job=j.id
      AND s.generation=j.generation WHERE j.id=? AND j.generation=?
      AND j.state='verifying' AND s.ordinal=? AND s.state='calling' AND s.attempt=?`,
    j.id, j.generation, ordinal, attempt), 'Coding model attempt changed', 409)
    const b = balance(j.space, now)
    requireThat(b.limit === null || b.actual + b.estimated + b.reserved + ceiling <= b.limit,
      'Daily token allowance too low for this coding step.', 409)
    requireThat(remote || !slot(), 'Model slot unavailable', 409)
    hold(j.space, model, attempt, period(now), ceiling - 4096, 4096)
    run(`INSERT INTO calls(attempt,job,generation,actor,payer,model,kind,started,period,ceiling,slot,remote,credential_owner)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, attempt, j.id, j.generation * 1000 + ordinal,
      j.actor, j.space, model, 'code', now, period(now), ceiling,
      remote ? null : 'busy', remote ? 1 : 0, providerOwner(j.space) || j.space)
  }).immediate()
}
export function reserveCodeReview(j: any, model: string, attempt: string,
                                  payload: string, remote = false) {
  const ceiling = Buffer.byteLength(payload) + 512 + 4096
  db.transaction(() => {
    const now = Date.now()
    requireThat(one(`SELECT 1 FROM code_publications p JOIN code_jobs j ON j.id=p.job
      WHERE p.job=? AND p.generation=j.generation AND j.state='ready_for_review'
      AND p.state='reviewing' AND p.attempt=? AND p.digest=?`,
    j.id, attempt, j.digest), 'Coding review attempt changed', 409)
    const b = balance(j.space, now)
    requireThat(b.limit === null || b.actual + b.estimated + b.reserved + ceiling <= b.limit,
      'Daily token allowance too low for this code review.', 409)
    requireThat(remote || !slot(), 'Model slot unavailable', 409)
    hold(j.space, model, attempt, period(now), ceiling - 4096, 4096)
    run(`INSERT INTO calls(attempt,job,generation,actor,payer,model,kind,started,period,ceiling,slot,remote,credential_owner)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, attempt, j.id, j.generation * 1000 + 900,
      j.actor, j.space, model, 'code-review', now, period(now), ceiling,
      remote ? null : 'busy', remote ? 1 : 0, providerOwner(j.space) || j.space)
  }).immediate()
}
export function finish(attempt: string, received: boolean, usage?: any) {
  const input = usage?.prompt_tokens,
    output = usage?.completion_tokens
  const actual =
    [input, output].every((n) => Number.isSafeInteger(n) && n >= 0) && Number.isSafeInteger(input + output)
      ? input + output
      : null
  db.transaction(() => {
    const now = Date.now()
    const changed = run(
      `UPDATE calls SET actual=?,finished=COALESCE(finished,?),
       slot=CASE WHEN cleared IS NOT NULL OR remote=1 OR ? THEN NULL ELSE 'unknown' END,
       cleared=CASE WHEN remote=1 AND NOT ? THEN COALESCE(cleared,?) ELSE cleared END
   WHERE attempt=? AND actual IS NULL`,
      actual,
      now,
      received ? 1 : 0,
      received ? 1 : 0,
      now,
      attempt,
    ).changes
    if (changed && actual !== null) receipt(attempt, input, output)
  }).immediate()
}
export function clearIdle(attempt: string) {
  requireThat(
    run("UPDATE calls SET slot=NULL,cleared=? WHERE attempt=? AND slot='unknown'", Date.now(), attempt)
      .changes,
    'Check the current hold first',
    409,
  )
}
export function recover() {
  db.transaction(() => {
    const now = Date.now()
    run(
      `UPDATE calls SET slot=CASE WHEN remote=1 THEN NULL ELSE 'unknown' END,
       finished=COALESCE(finished,?),
       cleared=CASE WHEN remote=1 THEN COALESCE(cleared,?) ELSE cleared END
       WHERE slot='busy'`,
      now,
      now,
    )
    // reserve commits before fetch. A new generation makes any delayed workflow a no-op.
    run(
      `UPDATE jobs SET state='queued', generation=generation+1, attempt=NULL, updated=?, detail='Queued'
       WHERE state='running' AND attempt IS NOT NULL AND receipt IS NULL AND selected IS NULL
       AND NOT EXISTS (SELECT 1 FROM calls WHERE job=jobs.id AND generation=jobs.generation)`,
      now,
    )
    run(
      "UPDATE jobs SET state='blocked',detail='Server interrupted. Check the last attempt before retrying.' WHERE state='running'",
    )
  }).immediate()
}
export function pick() {
  if (slot() || one("SELECT 1 FROM jobs WHERE state='running'")) return null
  // Last grant per person, then Space. The fifth slot belongs to the oldest
  // waiting review, even when interactive work keeps arriving.
  const streak = one(
    "SELECT COUNT(*) n FROM (SELECT kind FROM calls ORDER BY rowid DESC LIMIT 4) WHERE kind='answer'",
  ).n
  if (streak === 4) {
    const oldest = one(
      "SELECT id,generation FROM jobs WHERE state='queued' AND kind='review' ORDER BY created,rowid LIMIT 1",
    )
    if (oldest) return oldest
  }
  return one(`SELECT j.id,j.generation FROM jobs j WHERE state='queued'
 ORDER BY j.kind='answer' DESC,
 COALESCE((SELECT MAX(c.rowid) FROM calls c WHERE c.kind=j.kind AND c.actor=j.actor),0),
 COALESCE((SELECT MAX(c.rowid) FROM calls c WHERE c.kind=j.kind AND c.payer=j.source),0),
 j.created,j.rowid LIMIT 1`)
}
export function queueDetail(j: any) {
  const busy = slot()
  if (j.state === 'cancelled' && busy?.job === j.id)
    return busy.slot === 'unknown'
      ? 'Stop requested. The model may still be busy. Ask the host operator to check.'
      : 'Stop requested. The model provider is finishing its current call. Its answer will be discarded.'
  if (busy?.slot === 'unknown' && ['queued', 'blocked'].includes(j.state))
    return 'Model endpoint on hold. Ask the host operator to confirm it is idle.'
  if (j.state === 'queued' && busy?.job === j.id)
    return 'Finishing the previous model call. Its reply will be discarded before continuing.'
  if (j.state === 'queued' && Date.now() - j.updated >= 2000)
    return Date.now() - j.updated >= 300000
      ? 'Waiting over five minutes. Check the worker or stop this request.'
      : busy
        ? 'Waiting for the model provider.'
        : 'Waiting for a worker.'
  if (j.state === 'running' && Date.now() - j.updated >= 30000)
    return 'No result for 30 seconds. Still waiting for the model provider.'
}

// An exhausted workflow must not leave its generation stuck at the head of the queue.
export function blockClosed(job: string, generation: number) {
  run(
    "UPDATE jobs SET state='blocked',detail='Worker stopped before dispatch. Check the worker and retry.',updated=? WHERE id=? AND generation=? AND state='queued'",
    Date.now(),
    job,
    generation,
  )
}
