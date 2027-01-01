import { createHmac } from 'node:crypto'
import { db, one, run, secret } from './store'

// Separate from the client event stream and the recovery authority journal.
// A refused command has already rolled back when the HTTP boundary records it.
db.exec(`
 CREATE TABLE IF NOT EXISTS audit_installation(singleton INTEGER PRIMARY KEY CHECK(singleton=1),salt TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS denial_audit(
   id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, status INTEGER NOT NULL,
   actor TEXT NOT NULL, scope TEXT, operation TEXT NOT NULL, correlation TEXT);
 CREATE INDEX IF NOT EXISTS denial_age ON denial_audit(at);
 CREATE TRIGGER IF NOT EXISTS bounded_denials AFTER INSERT ON denial_audit
 BEGIN DELETE FROM denial_audit WHERE id<=NEW.id-10000; END;
`)
run('INSERT OR IGNORE INTO audit_installation VALUES(1,?)', secret())
const salt = one('SELECT salt FROM audit_installation').salt
const actions = new Set([
  'create',
  'judge',
  'ask',
  'narrow',
  'correct',
  'renew',
  'retry',
  'stop',
  'decline',
  'share',
  'resolve',
  'note',
  'forget',
  'tariff',
  'adjust',
  'viewerLimit',
  'allowance',
  'model',
  'restore',
  'save',
  'withdraw',
  'leave',
  'archive',
  'unarchive',
  'rename',
  'invite',
  'revoke',
  'confirm',
  'role',
])
function tag(kind: string, value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 100) return null
  return createHmac('sha256', salt)
    .update(kind + '\0' + value)
    .digest('hex')
    .slice(0, 32)
}
export function expireDenials(now = Date.now()) {
  run('DELETE FROM denial_audit WHERE at<=?', now - 90 * 86400000)
}
export type AuditContext = { actor?: string; body?: unknown }
export function recordDenial({ actor, body }: AuditContext, path: string, status: number) {
  if (!actor || ![403, 404, 409].includes(status)) return
  const request = body as Record<string, unknown> | undefined
  const action = request?.action
  let operation = 'other'
  if (path === '/command' && typeof action === 'string' && actions.has(action)) operation = action
  else if (path.startsWith('/transfer/')) operation = 'transfer'
  else if (path === '/purge/preview' || path.endsWith('/purge')) operation = 'purge'
  else if (['/search', '/doc', '/versions', '/attention', '/state'].includes(path)) operation = path.slice(1)
  else if (path.endsWith('/why')) operation = 'why'
  run(
    'INSERT INTO denial_audit(at,status,actor,scope,operation,correlation) VALUES(?,?,?,?,?,?)',
    Date.now(),
    status,
    tag('person', actor),
    tag('space', request?.scope),
    operation,
    tag('command', request?.key),
  )
}
