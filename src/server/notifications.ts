import { generateRequestDetails, generateVAPIDKeys, type PushSubscription } from 'web-push'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { all, db, dir, id, one, origin, requireThat, run } from './store'
import './review-decisions'

type Session = { id: string; session: string }
const keyPath = dir + '/web-push.json'
function keys() {
  if (!existsSync(keyPath))
    writeFileSync(keyPath, JSON.stringify(generateVAPIDKeys()), { mode: 0o600, flag: 'wx' })
  const { publicKey, privateKey } = JSON.parse(readFileSync(keyPath, 'utf8'))
  return { publicKey, privateKey, subject: process.env.JM_PUSH_CONTACT || origin }
}
const configured = () => /^(mailto:|https:\/\/)/.test(process.env.JM_PUSH_CONTACT || origin)

db.exec(`
CREATE TABLE IF NOT EXISTS web_alerts(
 session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
 endpoint TEXT UNIQUE, subscription TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS web_receipts(
 token TEXT PRIMARY KEY, session TEXT REFERENCES sessions(id) ON DELETE CASCADE,
 job TEXT, generation INTEGER, reminder INTEGER, until INTEGER, result INTEGER,
 UNIQUE(session,job,generation,reminder));
CREATE INDEX IF NOT EXISTS web_cleanup ON web_receipts(until);
`)

// Every dispatch and every wake-up checks both ends of the transfer.
// A permission change can win the race with a previously accepted push.
const authorized = `FROM sessions s
 JOIN people p ON p.id=s.person AND p.active=1
 JOIN review_decisions d ON d.actor=p.id AND d.state='pending'
 JOIN jobs j ON j.id=d.job AND j.generation=d.generation AND j.state='waiting' AND j.actor=p.id AND j.scope=p.id
 JOIN spaces a ON a.id=j.source AND a.epoch=j.epoch AND a.archived=0 AND a.model=j.model
 JOIN spaces b ON b.id=j.target AND b.epoch=j.targetEpoch AND b.archived=0
 JOIN members owner ON owner.space=a.id AND owner.person=p.id AND owner.role='owner'
 JOIN members recipient ON recipient.space=b.id AND recipient.person=p.id AND recipient.role IN ('owner','editor')`
const eligible = authorized + ' JOIN web_alerts w ON w.session=s.id'
const fresh = `s.expires>? AND d.expires>? AND NOT EXISTS(SELECT 1 FROM suppressed WHERE job=j.id)`

export function attention(me: Session, token?: string) {
  const now = Date.now()
  if (token !== undefined)
    return {
      eligible: !!one(
        `SELECT 1 ${eligible}
 JOIN web_receipts r ON r.session=w.session AND r.job=j.id AND r.generation=j.generation
 WHERE ${fresh} AND p.id=? AND w.session=? AND r.token=? AND r.until>? AND (r.result IS NULL OR r.result BETWEEN 200 AND 299)`,
        now,
        now,
        me.id,
        me.session,
        token,
        now,
      ),
    }
  const enabled = !!one(
    'SELECT 1 FROM web_alerts w JOIN sessions s ON s.id=w.session WHERE s.person=? AND s.id=? AND s.expires>?',
    me.id,
    me.session,
    now,
  )
  const actions = all(
    `SELECT 'review' AS action, d.expires ${authorized}
    WHERE ${fresh} AND p.id=? AND s.id=? ORDER BY d.expires`,
    now,
    now,
    me.id,
    me.session,
  )
  return { enabled, actions, publicKey: configured() ? keys().publicKey : null }
}

function current(me: Session, handle: string) {
  requireThat(
    one(
      `SELECT 1 FROM clients c JOIN sessions s ON s.id=c.session
 WHERE c.session=? AND c.handle=? AND s.person=? AND s.expires>?`,
      me.session,
      handle,
      me.id,
      Date.now(),
    ),
    'Session changed.',
    409,
  )
}

function request(sub: PushSubscription, token: string) {
  const u = new URL(sub.endpoint)
  const routes: Record<string, RegExp> = {
    'fcm.googleapis.com': /^\/(fcm\/send|wp)\/[A-Za-z0-9_:-]+$/,
    'updates.push.services.mozilla.com': /^\/wpush\/v[12]\/[A-Za-z0-9_=-]+$/,
    'web.push.apple.com': /^\/[A-Za-z0-9_-]+$/,
  }
  requireThat(
    u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      Object.hasOwn(routes, u.hostname) &&
      routes[u.hostname].test(u.pathname) &&
      sub.endpoint === u.href,
    'Unsupported push service.',
    400,
  )
  return generateRequestDetails(sub, token, { TTL: 60, vapidDetails: keys() })
}

export function subscribe(me: Session, handle: string, value: any) {
  current(me, handle)
  requireThat(configured(), 'Configure a push contact first.', 409)
  const sub = { endpoint: value?.endpoint, keys: { auth: value?.keys?.auth, p256dh: value?.keys?.p256dh } }
  requireThat(
    typeof sub.endpoint === 'string' &&
      sub.endpoint.length <= 2048 &&
      typeof sub.keys.auth === 'string' &&
      sub.keys.auth.length <= 24 &&
      typeof sub.keys.p256dh === 'string' &&
      sub.keys.p256dh.length <= 90,
    'Invalid subscription.',
    400,
  )
  try {
    request(sub, id())
  } catch {
    requireThat(false, 'Unsupported subscription.', 400)
  }
  requireThat(
    !one('SELECT 1 FROM web_alerts WHERE endpoint=? AND session<>?', sub.endpoint, me.session),
    'Already registered. Sign out the previous session.',
    409,
  )
  run('INSERT OR REPLACE INTO web_alerts VALUES(?,?,?)', me.session, sub.endpoint, JSON.stringify(sub))
}

export function unsubscribe(me: Session, handle: string) {
  current(me, handle)
  run('DELETE FROM web_alerts WHERE session=?', me.session)
  run('UPDATE web_receipts SET result=410 WHERE session=?', me.session)
}

export async function sendPush(sub: PushSubscription, token: string) {
  const r = request(sub, token)
  const res = await fetch(r.endpoint, {
    method: r.method,
    headers: r.headers,
    body: r.body ? new Uint8Array(r.body) : null,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  await res.body?.cancel()
  return res.status
}

function reserve(now: number) {
  const row = one(
    `SELECT w.session,w.subscription,d.job,d.generation,d.expires,(d.expires<=?) AS reminder
 ${eligible} WHERE ${fresh}
 AND NOT EXISTS(SELECT 1 FROM web_receipts r WHERE r.session=w.session AND r.job=d.job AND r.generation=d.generation AND r.reminder=(d.expires<=?))
 ORDER BY d.expires LIMIT 1`,
    now + 3600000,
    now,
    now,
    now + 3600000,
  )
  if (!row) return
  const token = id()
  run(
    'INSERT INTO web_receipts VALUES(?,?,?,?,?,?,NULL)',
    token,
    row.session,
    row.job,
    row.generation,
    row.reminder,
    row.expires,
  )
  return { ...row, token }
}

// Reserve before I/O so a restart cannot repeat an ambiguous send. The
// in-app deadline stays available even if the push service never replies.
export async function dispatch(send = sendPush, at?: number) {
  if (!configured()) return
  const now = () => at ?? Date.now()
  run('DELETE FROM web_receipts WHERE until<=?', now())
  run('DELETE FROM web_alerts WHERE session IN (SELECT id FROM sessions WHERE expires<=?)', now())
  for (let n = 0; n < 20; n++) {
    const row = db.transaction(reserve)(now())
    if (!row) return
    let status = 0
    try {
      status = await send(JSON.parse(row.subscription), row.token)
    } catch {}
    run('UPDATE web_receipts SET result=? WHERE token=? AND result IS NULL', status, row.token)
    if ([404, 410].includes(status))
      run('DELETE FROM web_alerts WHERE session=? AND subscription=?', row.session, row.subscription)
  }
}

// Native sign-in uses a nonpersistent WebView per window. Reserve at most one
// generic alert per decision phase and window, with no future OS scheduling.
db.exec(`
 CREATE TABLE IF NOT EXISTS mac_alerts(
 session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS mac_receipts(
 session TEXT REFERENCES sessions(id) ON DELETE CASCADE, job TEXT, generation INTEGER,
 reminder INTEGER, token TEXT UNIQUE, expires INTEGER,
 PRIMARY KEY(session,job,generation,reminder));
 CREATE INDEX IF NOT EXISTS mac_expiry ON mac_receipts(expires);
`)

export function macAlerts(me: Session, b: { action: string; token?: string }, now = Date.now()) {
  return db.transaction(() => {
    const session = me.session
    requireThat(
      one(
        `SELECT 1 FROM clients c JOIN sessions s ON c.session=s.id
  JOIN people p ON p.id=s.person AND p.active=1
  WHERE s.id=? AND s.person=? AND c.label='Apple app' AND s.expires>?`,
        session,
        me.id,
        now,
      ),
      'Sign in on this Mac.',
      403,
    )
    const due: string[] = [],
      active: string[] = []
    requireThat(['enable', 'disable', 'poll', 'check'].includes(b.action), 'Unknown alert request', 400)
    if (b.action === 'enable') run('INSERT OR IGNORE INTO mac_alerts VALUES(?)', session)
    if (b.action === 'disable') {
      run('DELETE FROM mac_alerts WHERE session=?', session)
      run('UPDATE mac_receipts SET token=NULL WHERE session=?', session)
    }
    const enabled = !!one('SELECT 1 FROM mac_alerts WHERE session=?', session)
    if (enabled && (b.action === 'poll' || b.action === 'check')) {
      run('DELETE FROM mac_receipts WHERE expires<=?', now)
      const rows = all(
        `SELECT d.job,d.generation,d.expires,(d.expires<=?) AS reminder ${authorized}
 WHERE ${fresh} AND s.id=? AND p.id=? ORDER BY d.expires`,
        now + 3600000,
        now,
        now,
        session,
        me.id,
      )
      for (const d of rows) {
        const phase = [session, d.job, d.generation, d.reminder]
        const prior = one(
          'SELECT token FROM mac_receipts WHERE session=? AND job=? AND generation=? AND reminder=?',
          ...phase,
        )
        if (prior?.token) {
          if (b.action === 'poll' || prior.token === b.token) active.push(prior.token)
        } else if (!prior && b.action === 'poll') {
          const token = id()
          run('INSERT INTO mac_receipts VALUES(?,?,?,?,?,?)', ...phase, token, d.expires)
          due.push(token)
          active.push(token)
        }
      }
    }
    return { enabled, due, active }
  })()
}
