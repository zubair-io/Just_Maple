import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server'
import { origin, id, secret, one, run, hash, requireThat, word, db } from './store'
const rpID = new URL(origin).hostname
const pending = new Map<
  string,
  { challenge: string; expires: number; kind: string; name: string; user: string; invite: string }
>()
const initial = () => !one('SELECT 1 FROM people WHERE active=1')
const invitation = (token: string) =>
  one('SELECT * FROM invitations WHERE digest=? AND expires>? AND claimant IS NULL', hash(token), Date.now())
export const cookie = (token: string, seconds = 604800) =>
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
export async function auth(path: string, b: any, me: any) {
  if (path === 'signout') {
    if (me) run('DELETE FROM sessions WHERE id=?', me.session)
    return Response.json({}, { headers: { 'Set-Cookie': cookie('', 0) } })
  }
  if (path === 'begin') {
    const register = b.kind === 'register'
    const key = id(),
      user = id(),
      name = register ? word(b.name, 60) : ''
    const invite = b.invite ? invitation(word(b.invite)) : null
    if (register)
      requireThat(
        invite || (initial() && process.env.JM_SETUP && b.setup === process.env.JM_SETUP),
        'Invalid setup or invitation',
        403,
      )
    const options = register
      ? await generateRegistrationOptions({
          rpName: 'Just Maple',
          rpID,
          userName: name + ' · ' + user.slice(0, 8),
          userDisplayName: name,
          userID: new TextEncoder().encode(user),
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        })
      : await generateAuthenticationOptions({ rpID, userVerification: 'required' })
    for (const [key, item] of pending) if (item.expires < Date.now()) pending.delete(key)
    requireThat(pending.size < 128, 'Try again later', 429)
    pending.set(key, {
      challenge: options.challenge,
      expires: Date.now() + 300000,
      name,
      user,
      kind: register ? 'register' : 'login',
      invite: invite?.id || '',
    })
    return Response.json({ key, options })
  }
  requireThat(path === 'finish')
  const item = pending.get(b.key)
  pending.delete(b.key)
  requireThat(item && item.expires > Date.now(), 'Sign-in expired', 401)
  const config = {
    expectedChallenge: item.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
  }
  if (item.kind === 'register') {
    const result = await verifyRegistrationResponse({ ...config, response: b.response })
    requireThat(result.verified && result.registrationInfo, 'Invalid registration', 401)
    const c = result.registrationInfo.credential
    db.transaction(() => {
      requireThat(
        item.invite ? invitation(b.invite)?.id === item.invite : initial(),
        'Setup no longer available',
        409,
      )
      run('INSERT INTO people VALUES(?,?,0,NULL)', item.user, item.name)
      run('INSERT INTO credentials VALUES(?,?,?,?)', c.id, item.user, c.publicKey, c.counter)
    })()
    return Response.json({ verify: true })
  }
  const c = one('SELECT * FROM credentials WHERE id=?', b.response.id)
  requireThat(c, 'Unknown passkey', 401)
  const result = await verifyAuthenticationResponse({
    ...config,
    response: b.response,
    credential: { id: c.id, publicKey: new Uint8Array(c.key), counter: c.counter },
  })
  requireThat(result.verified, 'Invalid passkey', 401)
  const token = secret()
  db.transaction(() => {
    requireThat(
      run(
        'UPDATE credentials SET counter=? WHERE id=? AND counter=?',
        result.authenticationInfo.newCounter,
        c.id,
        c.counter,
      ).changes,
    )
    if (initial()) {
      requireThat(!b.invite)
      run('UPDATE people SET active=1 WHERE id=?', c.person)
    }
    if (b.invite) {
      const inv = invitation(word(b.invite))
      requireThat(
        inv && !one('SELECT 1 FROM members WHERE space=? AND person=?', inv.space, c.person),
        'Invite unavailable',
        409,
      )
      run('UPDATE invitations SET claimant=? WHERE id=?', c.person, inv.id)
    }
    run('INSERT INTO sessions VALUES(?,?,?,?)', hash(token), c.person, c.id, Date.now() + 604800)
  })()
  return Response.json({}, { headers: { 'Set-Cookie': cookie(token) } })
}
