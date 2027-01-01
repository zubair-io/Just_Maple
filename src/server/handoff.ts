import { createHash, createPublicKey, verify, randomBytes } from 'node:crypto'
import { origin, hash, one, requireThat, word } from './store'

export const callback = 'app.justmaple.blackmaple:/session'
export const previewCallback = 'app.justmaple.blackmaple.preview:/session'
const opaque = () => randomBytes(32).toString('base64url')
function token(value: unknown) {
  requireThat(typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value), 'Invalid sign-in request', 400)
  return value
}
export function binding(data: any) {
  requireThat(
    data?.home === origin &&
      data.method === 'S256' &&
      (data.callback === callback || data.callback === previewCallback),
    'Wrong sign-in destination',
    400,
  )
  const key = createPublicKey({
    key: Buffer.from(word(data.key, 160), 'base64url'),
    format: 'der',
    type: 'spki',
  })
  requireThat(
    key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1',
    'Invalid device key',
    400,
  )
  return { key, challenge: token(data.challenge), state: token(data.state) }
}
type Ticket = ReturnType<typeof binding> & {
  person: string
  credential: string
  expires: number
  nonce?: string
}
// Intentionally ephemeral. Restarting the home requires a fresh browser assertion.
const tickets = new Map<string, Ticket>()
export function issue(data: ReturnType<typeof binding>, person: string, credential: string) {
  for (const [key, t] of tickets) if (t.expires <= Date.now()) tickets.delete(key)
  requireThat(tickets.size < 128, 'Too many sign-in attempts', 429)
  const code = opaque()
  tickets.set(hash(code), { ...data, person, credential, expires: Date.now() + 60000 })
  return { code, state: data.state }
}
export function exchange(path: string, body: any) {
  const digest = hash(token(body.code))
  const ticket = tickets.get(digest)
  requireThat(ticket && ticket.expires > Date.now() && ticket.state === body.state, 'Sign-in expired', 401)
  if (path === 'nonce') {
    requireThat(!ticket.nonce, 'Already challenged', 409)
    ticket.nonce = opaque()
    return { nonce: ticket.nonce }
  }
  requireThat(path === 'redeem' && ticket.nonce, 'Missing challenge', 401)
  const challenge = createHash('sha256').update(token(body.verifier)).digest('base64url')
  requireThat(
    challenge === ticket.challenge &&
      verify(
        'sha256',
        Buffer.from(ticket.nonce),
        ticket.key,
        Buffer.from(word(body.signature, 128), 'base64url'),
      ),
    'Device verification failed',
    401,
  )
  requireThat(
    one(
      'SELECT 1 FROM credentials c JOIN people p ON p.id=c.person WHERE c.id=? AND c.person=? AND p.active=1',
      ticket.credential,
      ticket.person,
    ),
  )
  tickets.delete(digest)
  return { person: ticket.person, credential: ticket.credential }
}
