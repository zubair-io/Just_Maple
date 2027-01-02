import { access, db, one, all, run, requireThat, word } from './store'
import { binding, providerOwner } from './providers'

// USD micro-units. One immutable rate card per owner decision. Only the
// bounded input/output + fixed per request profile is supported.
db.exec(`
CREATE TABLE IF NOT EXISTS tariffs(
 scope TEXT,version INTEGER,model TEXT,owner TEXT,inputRate INTEGER,outputRate INTEGER,fixed INTEGER,cap INTEGER,
 PRIMARY KEY(scope,version));
CREATE TABLE IF NOT EXISTS charges(
 attempt TEXT PRIMARY KEY,scope TEXT,period TEXT,version INTEGER,maximum INTEGER);
CREATE INDEX IF NOT EXISTS chargePeriod ON charges(scope,period);
CREATE TABLE IF NOT EXISTS settlements(
 attempt TEXT,version INTEGER,kind TEXT,amount INTEGER,delta INTEGER,at INTEGER,actor TEXT,reason TEXT,proof TEXT,
 PRIMARY KEY(attempt,version));
CREATE VIEW IF NOT EXISTS spending AS
 SELECT c.*,s.amount,s.kind,coalesce(s.version,0) revision
 FROM charges c LEFT JOIN settlements s ON s.attempt=c.attempt
 AND s.version=(SELECT max(version) FROM settlements WHERE attempt=c.attempt);
`)
const card = (scope: string) =>
  one('SELECT * FROM tariffs WHERE scope=? ORDER BY version DESC LIMIT 1', scope)
function money(n: number, max = 1e12) {
  requireThat(Number.isSafeInteger(n) && n >= 0 && n <= max, 'Enter a valid amount in USD micro-units.', 400)
  return n
}
export function approve(actor: string, scope: string, b: any) {
  const s = access(actor, scope)
  requireThat(actor === scope || providerOwner(scope) === actor ||
    (!binding(scope).configured && s.role === 'owner' && binding(scope).localAvailable),
  'Only the connection owner can set model rates', 403)
  const previous = card(scope)
  requireThat(
    s.model && s.model === b.model && (previous?.version ?? 0) === b.version,
    'Model or rates changed. Refresh before setting rates.',
    409,
  )
  const input = money(b.inputRate, 1000000),
    output = money(b.outputRate, 1000000),
    fixed = money(b.fixed)
  requireThat(input + output + fixed > 0, 'At least one rate must be positive.', 400)
  run(
    'INSERT INTO tariffs VALUES(?,?,?,?,?,?,?,?)',
    scope,
    b.version + 1,
    s.model,
    actor,
    input,
    output,
    fixed,
    money(b.cap),
  )
}
const totals = (scope: string, period: string) =>
  one(
    `
 SELECT COALESCE(SUM(CASE WHEN kind IS NULL THEN maximum END),0) reserved,
 COALESCE(SUM(CASE WHEN kind='estimate' THEN amount END),0) estimated,
 COALESCE(SUM(CASE WHEN kind IN ('receipt','owner') THEN amount END),0) settled
 FROM spending WHERE scope=? AND period=?`,
    scope,
    period,
  )
function excess(scope: string, period: string, cap: number) {
  return one(
    `SELECT s.period FROM spending s JOIN tariffs t ON t.scope=s.scope AND t.version=s.version
 WHERE s.scope=? AND s.period<>? GROUP BY s.period
 HAVING SUM(coalesce(s.amount,s.maximum))>max(max(t.cap),?) LIMIT 1`,
    scope,
    period,
    cap,
  )?.period
}
export function spending(scope: string, period: string) {
  const t = card(scope)
  if (!t) return null
  const { owner, ...rates } = t
  const pending = all(
    `SELECT s.attempt,s.revision,s.period,s.maximum,s.amount,s.kind FROM spending s JOIN calls c USING(attempt)
 WHERE s.scope=? AND c.finished IS NOT NULL ORDER BY (s.kind IS NULL OR s.kind='estimate') DESC,c.started DESC LIMIT 20`,
    scope,
  )
  return { ...rates, ...totals(scope, period), pending, over: excess(scope, period, t.cap) }
}
function price(t: any, input: number, output: number) {
  return money(t.fixed + t.inputRate * input + t.outputRate * output, Number.MAX_SAFE_INTEGER)
}
// Called inside the same immediate transaction that grants the endpoint.
export function hold(
  scope: string,
  model: string,
  attempt: string,
  period: string,
  input: number,
  output: number,
) {
  const t = card(scope)
  if (!t) return
  requireThat(
    t.model === model &&
      (t.owner === scope || t.owner === providerOwner(scope) ||
        (!binding(scope).configured && binding(scope).localAvailable &&
          one("SELECT 1 FROM members WHERE space=? AND person=? AND role='owner'", scope, t.owner))),
    'Owner must confirm the rates for this model.',
    409,
  )
  const maximum = price(t, input, output)
  const b = totals(scope, period)
  requireThat(
    !excess(scope, period, t.cap) && b.reserved + b.estimated + b.settled + maximum <= t.cap,
    'Daily USD allowance exceeded. Ask the owner to check the limit and outstanding estimates.',
    409,
  )
  run('INSERT INTO charges VALUES(?,?,?,?,?)', attempt, scope, period, t.version, maximum)
}
function post(
  row: any,
  kind: string,
  amount: number,
  actor: string | null = null,
  reason: string | null = null,
  proof: string | null = null,
) {
  run(
    'INSERT INTO settlements VALUES(?,?,?,?,?,?,?,?,?)',
    row.attempt,
    row.revision + 1,
    kind,
    amount,
    amount - (row.amount ?? 0),
    Date.now(),
    actor,
    reason,
    proof,
  )
}
export function receipt(attempt: string, input: number, output: number) {
  const row = one('SELECT * FROM spending WHERE attempt=?', attempt)
  if (!row || row.kind === 'receipt') return
  const t = one('SELECT * FROM tariffs WHERE scope=? AND version=?', row.scope, row.version)
  post(row, 'receipt', price(t, input, output))
}
export function adjust(actor: string, scope: string, b: any) {
  const s = access(actor, scope)
  requireThat(actor === scope || providerOwner(scope) === actor ||
    (!binding(scope).configured && s.role === 'owner' && binding(scope).localAvailable),
  'Only the connection owner can adjust spending', 403)
  const row = one('SELECT * FROM spending WHERE scope=? AND attempt=?', scope, word(b.attempt))
  requireThat(
    row &&
      row.revision === b.revision &&
      one('SELECT finished FROM calls WHERE attempt=?', row.attempt)?.finished != null,
    'Check the latest settlement before adjusting.',
    409,
  )
  post(row, 'owner', money(b.amount), actor, word(b.reason, 300), word(b.proof, 300))
}
const due = `SELECT s.* FROM spending s JOIN calls c USING(attempt)
 WHERE s.kind IS NULL AND c.actual IS NULL AND c.finished<=?`
export function dueEstimate() {
  return one(due + ' LIMIT 1', Date.now() - 900000)?.attempt
}
export function estimate(attempt: string) {
  db.transaction(() => {
    const row = one(due + ' AND s.attempt=?', Date.now() - 900000, attempt)
    if (row) post(row, 'estimate', row.maximum)
  }).immediate()
}
