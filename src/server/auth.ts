import { activeKey, removeKey, passkeys } from './passkeys'
import { binding, issue, exchange } from './handoff'
import { agentDevices, devicePublicKey, registerAgentDevice, revokeAgentDevice } from './agent-devices'
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server'
import { origin, id, all, secret, one, run, hash, requireThat, word, db } from './store'
const rpID = new URL(origin).hostname
const pending = new Map<
  string,
  {
    browser?: string
    staged?: { id: string; publicKey: Uint8Array; counter: number }
    challenge: string
    expires: number
    kind: string
    name: string
    user: string
    invite: string
    native?: ReturnType<typeof binding>
    revoke?: string
    agent?: { label: string; publicKey: Buffer }
    agentRevoke?: string
    target?: string
    session?: string
  }
>()
function enrollmentBrowser(request?: Request) {
  const token = request?.headers.get('Cookie')?.match(/(?:^|; *)jm-enrollment=([^;]+)/)?.[1]
  return token ? hash(token) : undefined
}
const invitation = (token: string) =>
  one('SELECT * FROM invitations WHERE digest=? AND expires>? AND claimant IS NULL', hash(token), Date.now())
const sessionSeconds = 7 * 24 * 60 * 60
export const cookie = (token: string, seconds = sessionSeconds) =>
  'jm=' +
  token +
  '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
  seconds +
  (origin.startsWith('https:') ? '; Secure' : '')
export function who(req: Request) {
  const token = hash(req.headers.get('Cookie')?.match(/(?:^|; )jm=([^;]+)/)?.[1] || '')
  return one(
    'SELECT p.*,s.id session FROM sessions s JOIN people p ON p.id=s.person WHERE s.id=? AND expires>?',
    token,
    Date.now(),
  )
}
db.exec(`CREATE TABLE IF NOT EXISTS clients(session TEXT PRIMARY KEY,handle TEXT UNIQUE,label TEXT,created INTEGER);
CREATE TRIGGER IF NOT EXISTS clear_client AFTER DELETE ON sessions BEGIN DELETE FROM clients WHERE session=old.id; END;`)
for (const s of all('SELECT id FROM sessions WHERE id NOT IN (SELECT session FROM clients)'))
  run("INSERT INTO clients VALUES(?,?,'Browser',NULL)", s.id, id())
function createSession(person: string, credential: string, label: string) {
  const token = secret()
  run(
    'INSERT INTO sessions VALUES(?,?,?,?)',
    hash(token),
    person,
    credential,
    Date.now() + sessionSeconds * 1000,
  )
  run('INSERT INTO clients VALUES(?,?,?,?)', hash(token), id(), label, Date.now())
  return Response.json({}, { headers: { 'Set-Cookie': cookie(token), 'Cache-Control': 'no-store' } })
}
db.exec(`CREATE TABLE IF NOT EXISTS draft_keys(
 session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, material BLOB NOT NULL)`)
export function draftKey(me: any) {
  const current = one('SELECT material FROM draft_keys WHERE session=?', me.session)
  if (current) return Buffer.from(current.material).toString('base64')
  const material = crypto.getRandomValues(new Uint8Array(32))
  run('INSERT INTO draft_keys VALUES(?,?)', me.session, material)
  return Buffer.from(material).toString('base64')
}
export function devices(me: any) {
  return all(
    'SELECT c.handle,c.label,c.created,s.expires,s.id=? AS current FROM sessions s JOIN clients c ON s.id=c.session WHERE s.person=? AND s.expires>? ORDER BY s.expires DESC',
    me.session,
    me.id,
    Date.now(),
  )
}
export async function auth(path: string, b: any, me: any, request?: Request) {
  if (path === 'nonce') return Response.json(exchange(path, b), { headers: { 'Cache-Control': 'no-store' } })
  if (path === 'redeem')
    return db
      .transaction(() => {
        const device = exchange(path, b)
        requireThat(device.person && device.credential)
        return createSession(device.person, device.credential, 'Apple app')
      })
      .immediate()
  if (path === 'signout') {
    if (me) run('DELETE FROM sessions WHERE id=?', me.session)
    return Response.json({}, { headers: { 'Set-Cookie': cookie('', 0) } })
  }
  if (path === 'begin') {
    requireThat(['login', 'register', 'native', 'revoke', 'addKey', 'removeKey',
      'agentRegister', 'agentRevoke'].includes(b.kind))
    const target = b.kind === 'removeKey' ? word(b.handle) : undefined
    const current = target || ['addKey', 'agentRegister', 'agentRevoke'].includes(b.kind)
      ? activeKey(me, me?.session) : null
    if (target) requireThat(passkeys(me).some((k) => !k.current && k.handle === target))
    const native = b.kind === 'native' ? binding(b.native) : undefined
    const revoke = b.kind === 'revoke' ? word(b.handle) : undefined
    if (revoke) requireThat(me?.active && devices(me).some((d) => d.handle === revoke && !d.current))
    const agent = b.kind === 'agentRegister'
      ? { label: word(b.name, 60), publicKey: devicePublicKey(b.publicKey) } : undefined
    const agentRevoke = b.kind === 'agentRevoke' ? word(b.device) : undefined
    if (agentRevoke) requireThat(agentDevices(me.id).some((d: any) => d.id === agentRevoke && !d.revoked),
      'Device unavailable', 409)
    const register = b.kind === 'register'
    const key = id(),
      user = id(),
      name = register || b.kind === 'addKey' ? word(b.name, 60) : ''
    const invite = b.invite ? invitation(word(b.invite)) : null
    if (b.invite) requireThat(invite, 'Invitation no longer available', 410)
    const options = register
      ? await generateRegistrationOptions({
          rpName: 'Just Maple',
          rpID,
          userName: name + ' · ' + user.slice(0, 8),
          userDisplayName: name,
          userID: new TextEncoder().encode(user),
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        })
      : await generateAuthenticationOptions({
          rpID,
          userVerification: 'required',
          allowCredentials: current ? [{ id: current }] : undefined,
        })
    for (const [key, item] of pending) if (item.expires < Date.now()) pending.delete(key)
    requireThat(pending.size < 128, 'Try again later', 429)
    const token = register ? secret() : undefined
    const browser = token ? hash(token) : undefined
    const expires = Date.now() + 300000
    pending.set(key, {
      browser,
      challenge: options.challenge,
      expires,
      name,
      user,
      kind: b.kind,
      native,
      revoke,
      agent,
      agentRevoke,
      target,
      session: me?.session,
      invite: invite?.id || '',
    })
    return Response.json(
      { key, options },
      token
        ? {
            headers: {
              'Set-Cookie': cookie(token, 300).replace(/^jm=/, 'jm-enrollment='),
              'Cache-Control': 'no-store',
            },
          }
        : undefined,
    )
  }
  requireThat(path === 'finish')
  const item = pending.get(b.key)
  requireThat(item && item.expires > Date.now(), 'Sign-in expired', 401)
  if (item.browser) {
    requireThat(enrollmentBrowser(request) === item.browser, 'Continue in the original browser', 403)
  }
  pending.delete(b.key)
  const config = {
    expectedChallenge: item.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
  }
  if (item.kind === 'register' || item.kind === 'attach') {
    const result = await verifyRegistrationResponse({ ...config, response: b.response })
    requireThat(result.verified && result.registrationInfo, 'Invalid registration', 401)
    const c = result.registrationInfo.credential
    if (item.kind === 'attach') {
      db.transaction(() => {
        activeKey(me, item.session!)
        requireThat(me.id === item.user)
        run('INSERT INTO credentials VALUES(?,?,?,?)', c.id, item.user, c.publicKey, c.counter)
        run('UPDATE key_labels SET label=? WHERE credential=?', item.name, c.id)
      }).immediate()
      return Response.json({ verify: true })
    }
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      allowCredentials: [{ id: c.id }],
    })
    const key = id()
    pending.set(key, { ...item, kind: 'enroll', challenge: options.challenge, staged: c })
    return Response.json({ key, options }, { headers: { 'Cache-Control': 'no-store' } })
  }
  const c = item.staged
    ? { ...item.staged, key: item.staged.publicKey, person: item.user }
    : one('SELECT * FROM credentials WHERE id=?', b.response.id)
  requireThat(c && c.id === b.response.id, 'Unknown passkey', 401)
  const result = await verifyAuthenticationResponse({
    ...config,
    response: b.response,
    credential: { id: c.id, publicKey: new Uint8Array(c.key), counter: c.counter },
  })
  requireThat(result.verified, 'Invalid passkey', 401)
  if (item.kind === 'addKey' || item.kind === 'removeKey') {
    requireThat(activeKey(me, item.session!) === c.id && me.id === c.person, 'Use the current passkey', 403)
    const options =
      item.kind === 'addKey'
        ? await generateRegistrationOptions({
            rpName: 'Just Maple',
            rpID,
            userName: me.name + ' · ' + me.id.slice(0, 8),
            userDisplayName: me.name,
            userID: new TextEncoder().encode(me.id),
            authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
            excludeCredentials: all('SELECT id FROM credentials WHERE person=?', me.id),
          })
        : null
    return db
      .transaction(() => {
        requireThat(activeKey(me, item.session!) === c.id)
        requireThat(
          run(
            'UPDATE credentials SET counter=? WHERE id=? AND counter=?',
            result.authenticationInfo.newCounter,
            c.id,
            c.counter,
          ).changes,
        )
        if (!options) {
          removeKey(me, item.target!, c.id)
          return Response.json({})
        }
        const key = id()
        pending.set(key, {
          ...item,
          user: me.id,
          kind: 'attach',
          expires: Date.now() + 120000,
          challenge: options.challenge,
        })
        return Response.json({ key, options })
      })
      .immediate()
  }
  if (item.kind === 'agentRegister' || item.kind === 'agentRevoke') {
    requireThat(activeKey(me, item.session!) === c.id && me.id === c.person,
      'Use the current passkey', 403)
    return db.transaction(() => {
      requireThat(activeKey(me, item.session!) === c.id, 'Passkey changed', 409)
      requireThat(run('UPDATE credentials SET counter=? WHERE id=? AND counter=?',
        result.authenticationInfo.newCounter, c.id, c.counter).changes, 'Passkey changed', 409)
      return Response.json(item.agent
        ? registerAgentDevice(me.id, c.id, item.agent.label, item.agent.publicKey)
        : revokeAgentDevice(me.id, item.agentRevoke!))
    }).immediate()
  }
  return db
    .transaction(() => {
      if (item.staged) {
        requireThat(
          item.expires > Date.now() &&
            (item.invite ? invitation(word(b.invite))?.id === item.invite : !b.invite),
          item.invite ? 'Invitation no longer available' : 'Registration expired',
          item.invite ? 410 : 409,
        )
        run('INSERT INTO people VALUES(?,?,1,NULL)', item.user, item.name)
        run('INSERT INTO credentials VALUES(?,?,?,?)', c.id, item.user, c.key, c.counter)
      }
      requireThat(
        run(
          'UPDATE credentials SET counter=? WHERE id=? AND counter=?',
          result.authenticationInfo.newCounter,
          c.id,
          c.counter,
        ).changes,
      )
      if (item.native || item.revoke) {
        requireThat(one('SELECT 1 FROM people WHERE id=? AND active=1', c.person))
        if (item.native)
          return Response.json(issue(item.native, c.person, c.id), {
            headers: { 'Cache-Control': 'no-store' },
          })
        requireThat(
          me?.id === c.person &&
            me.session === item.session &&
            one('SELECT 1 FROM sessions WHERE id=? AND expires>?', me.session, Date.now()),
        )
        requireThat(
          run(
            'DELETE FROM sessions WHERE person=? AND id<>? AND id=(SELECT session FROM clients WHERE handle=?)',
            c.person,
            me.session,
            item.revoke,
          ).changes,
        )
        return Response.json({})
      }
      if (b.invite) {
        const inv = invitation(word(b.invite))
        requireThat(inv, 'Invitation no longer available', 410)
        requireThat(
          !one('SELECT 1 FROM members WHERE space=? AND person=?', inv.space, c.person),
          'Invite unavailable',
          409,
        )
        run('UPDATE invitations SET claimant=? WHERE id=?', c.person, inv.id)
      }
      return createSession(c.person, c.id, 'Browser')
    })
    .immediate()
}
