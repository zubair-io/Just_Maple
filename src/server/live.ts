import { all, db, id, one } from './store'
import { snapshot } from './api'
import { devices } from './auth'
import { passkeys } from './passkeys'
import { agentDevices } from './agent-devices'

// Only committed records can advance the feed. Emit no document text, object
// IDs, sequence numbers or member names on a potentially buffered connection.
db.exec(`
CREATE INDEX IF NOT EXISTS event_scope ON events(scope,id);
CREATE INDEX IF NOT EXISTS member_person ON members(person,space);
CREATE TRIGGER IF NOT EXISTS jobs_live AFTER UPDATE OF state,detail ON jobs
 WHEN old.state IS NOT new.state OR old.detail IS NOT new.detail BEGIN
 INSERT INTO events(scope,kind,actor,at) VALUES(new.scope,'progress',new.actor,unixepoch()*1000);
 END;
CREATE TRIGGER IF NOT EXISTS claim_live AFTER UPDATE OF claimant ON invitations BEGIN
 INSERT INTO events(scope,kind,actor,at) VALUES(new.owner,'claim',new.owner,unixepoch()*1000);
 END;
CREATE TRIGGER IF NOT EXISTS new_device_live AFTER INSERT ON sessions BEGIN
 INSERT INTO events(scope,kind,actor,at) VALUES(new.person,'devices',new.person,unixepoch()*1000);
 END;
CREATE TRIGGER IF NOT EXISTS charge_live AFTER INSERT ON settlements BEGIN
 INSERT INTO events(scope,kind,actor,at)
 SELECT m.person,'billing',m.person,unixepoch()*1000 FROM charges c
 JOIN members m ON m.space=c.scope AND m.role='owner' WHERE c.attempt=new.attempt;
 END;
CREATE TRIGGER IF NOT EXISTS device_live AFTER DELETE ON sessions BEGIN
 INSERT INTO events(scope,kind,actor,at) VALUES(old.person,'devices',old.person,unixepoch()*1000);
 END;
`)

type Identity = { id: string; session: string; active: number }
type Mark = {
  actor: string
  session: string
  grants: string
  editing: Map<string, string>
  high: number
  expires: number
}
const cursors = new Map<string, Mark>()
const lifetime = 300000
function remember(m: Mark) {
  const key = id()
  while (cursors.size >= 4096) cursors.delete(cursors.keys().next().value!)
  cursors.set(key, m)
  return key
}
function mark(me: Identity): Mark {
  const grants = all(
    `SELECT s.id,s.epoch,s.archived,s.name,m.role FROM members m JOIN spaces s ON m.space=s.id
 WHERE m.person=? ORDER BY s.id`,
    me.id,
  )
  // Presence expires without a durable event. Compare only currently
  // visible editing indicators. Never write them into the recovery journal.
  const editing = new Map<string, string>()
  for (const row of all(
    `SELECT DISTINCT e.space,e.doc,s.person FROM presence e
 JOIN sessions s ON s.id=e.session AND s.expires>?
 JOIN spaces w ON w.id=e.space AND w.epoch=e.epoch AND w.archived=0
 JOIN members viewer ON viewer.space=w.id AND viewer.person=?
 JOIN members editor ON editor.space=w.id AND editor.person=s.person AND editor.role IN ('editor','owner')
 WHERE e.editing=1 AND e.expires>? AND s.person<>? ORDER BY e.space,e.doc,s.person`,
    Date.now(),
    me.id,
    Date.now(),
    me.id,
  ))
    editing.set(row.space, (editing.get(row.space) || '') + row.doc + row.person)
  return {
    editing,
    actor: me.id,
    session: me.session,
    grants: JSON.stringify([me.active, grants, new Date().toISOString().slice(0, 10)]),
    high: one('SELECT coalesce(max(id),0) n FROM events').n,
    expires: Date.now() + lifetime,
  }
}
function changes(previous: Mark | undefined, next: Mark): Set<string> | undefined {
  if (
    !previous ||
    previous.expires <= Date.now() ||
    previous.session !== next.session ||
    previous.actor !== next.actor ||
    previous.grants !== next.grants ||
    previous.high > next.high
  )
    return
  const result =
    previous.high === next.high
      ? new Set<string>()
      : new Set<string>(
          all(
            `SELECT DISTINCT scope FROM events WHERE id>? AND id<=?
 AND (scope=? OR scope IN (SELECT space FROM members WHERE person=?))`,
            previous.high,
            next.high,
            next.actor,
            next.actor,
          ).map((r) => r.scope),
        )
  for (const scope of [...previous.editing.keys(), ...next.editing.keys()])
    if (previous.editing.get(scope) !== next.editing.get(scope)) result.add(scope)
  return result
}
export function stateFor(me: any, after?: string) {
  return db.transaction(() => {
    const next = mark(me)
    const scopes = me.active ? changes(cursors.get(after || ''), next) : undefined
    // Personal status can also refer to work in a changed Space.
    if (scopes?.has(me.id)) {
      // Private signals include invitation claims and Space-funded private work.
      // Refresh owner budgets and the current Viewer’s remaining reads privately.
      for (const row of all("SELECT space FROM members WHERE person=? AND role IN ('owner','viewer')", me.id))
        scopes.add(row.space)
    }
    scopes?.add(me.id)
    const result = snapshot(me, scopes)
    return {
      ...result,
      devices: devices(me),
      agentDevices: agentDevices(me.id),
      passkeys: passkeys(me),
      partial: !!scopes,
      cursor: remember(next),
    }
  })()
}

const clients = new Set<() => void>()
export function closeStreams() {
  for (const close of clients) close()
}
export function events(req: Request, me: Identity) {
  const url = new URL(req.url)
  let previous = cursors.get(req.headers.get('Last-Event-ID') || url.searchParams.get('cursor') || '')
  const encoder = new TextEncoder()
  let close = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false,
        lastSent = 0,
        lastCheck = 0,
        lastVersion = ''
      const tick = () => {
        if (closed) return
        try {
          const now = Date.now()
          const version = one('SELECT total_changes() n').n + ':' + one('PRAGMA data_version').data_version
          if (version === lastVersion && now - lastCheck < 1000) return
          lastVersion = version
          lastCheck = now
          const current = one(
            `SELECT p.id,p.active,s.id session FROM people p JOIN sessions s ON s.person=p.id
      WHERE s.id=? AND p.id=? AND s.expires>?`,
            me.session,
            me.id,
            now,
          )
          if (!current) {
            controller.enqueue(encoder.encode('data: revoked\n\n'))
            close()
            return
          }
          const next = mark(current)
          const scopes = changes(previous, next)
          previous = next
          if (scopes?.size === 0 && now - lastSent < 10000) return
          if ((controller.desiredSize ?? 0) <= 0) {
            close()
            return
          }
          const signal = !scopes ? 'reset' : scopes.size ? 'changed' : 'alive'
          controller.enqueue(encoder.encode('id: ' + remember(next) + '\ndata: ' + signal + '\n\n'))
          lastSent = now
        } catch {
          close()
        }
      }
      const timer = setInterval(tick, 60)
      close = () => {
        if (closed) return
        closed = true
        clearInterval(timer)
        clients.delete(close)
        req.signal.removeEventListener('abort', close)
        try {
          controller.close()
        } catch {}
      }
      clients.add(close)
      req.signal.addEventListener('abort', close, { once: true })
      if (req.signal.aborted) close()
      else tick()
    },
    cancel() {
      close()
    },
  })
  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  })
}
