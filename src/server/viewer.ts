import { access, db, one, requireThat, run } from './store'
const defaultLimit = 20
db.exec(`
CREATE TABLE IF NOT EXISTS viewer_limits(scope TEXT PRIMARY KEY, ceiling INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS viewer_reads(attempt TEXT PRIMARY KEY,scope TEXT,person TEXT,period TEXT);
CREATE INDEX IF NOT EXISTS daily_reads ON viewer_reads(person,period,scope);
CREATE TABLE IF NOT EXISTS former_members(space TEXT,person TEXT,PRIMARY KEY(space,person));
CREATE TRIGGER IF NOT EXISTS fence_departure AFTER DELETE ON members BEGIN
 INSERT OR IGNORE INTO former_members VALUES(old.space,old.person);
END;
`)
export function viewerLimit(space: string): number {
  return one('SELECT ceiling FROM viewer_limits WHERE scope=?', space)?.ceiling ?? defaultLimit
}
export function setViewerLimit(actor: string, space: string, limit: number) {
  requireThat(space !== actor && access(actor, space, 'owner').role === 'owner', 'Owner only', 403)
  requireThat(Number.isSafeInteger(limit) && limit >= 0 && limit <= defaultLimit, 'Choose 0 to 20 reads', 400)
  run(
    'INSERT INTO viewer_limits VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET ceiling=excluded.ceiling',
    space,
    limit,
  )
}
export function viewerReads(person: string, space: string, now = Date.now()) {
  const period = new Date(now).toISOString().slice(0, 10)
  const limit = viewerLimit(space)
  const used = one(
    'SELECT count(*) n FROM viewer_reads WHERE person=? AND period=? AND scope=?',
    person,
    period,
    space,
  ).n
  return { limit, remaining: Math.max(0, limit - used), period }
}
// The caller holds the same immediate transaction as the physical slot,
// token reservation and spending hold. A failed reservation rolls all back.
export function reserveViewer(j: any, attempt: string, now: number) {
  if (j.actor === j.source) return
  const member = access(j.actor, j.source)
  requireThat(!member.archived && member.epoch === j.epoch, 'Space access changed', 409)
  if (member.role !== 'viewer') return
  requireThat(j.scope === j.actor, 'Viewers can only ask privately', 403)
  const quota = viewerReads(j.actor, j.source, now)
  requireThat(
    quota.remaining > 0,
    quota.limit === 0
      ? 'The Owner paused Viewer model reads. You can still search and read documents.'
      : 'Daily Viewer limit reached. Resets at 00:00 UTC. You can still search and read documents.',
    409,
  )
  run('INSERT INTO viewer_reads VALUES(?,?,?,?)', attempt, j.source, j.actor, quota.period)
}
