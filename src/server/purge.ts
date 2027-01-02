import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server'
import { all, db, id, one, origin, requireThat, run, word } from './store'
import { apply, plan } from './erasure'

const rpID = new URL(origin).hostname
type Intent = {
  actor: string
  session: string
  expires: number
  challenge: string
  binding: string
  path: string
  input: { scope: string; epoch: number; kind: string; ref: string; version: number }
}
const pending = new Map<string, Intent>()
export async function purge(path: string, b: any, me: any) {
  if (path === '/purge/preview') {
    const input = {
      scope: word(b.scope),
      epoch: b.epoch,
      kind: word(b.kind),
      ref: word(b.ref),
      version: b.version,
    }
    const { binding, impact } = plan(me.id, input)
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      allowCredentials: all('SELECT id FROM credentials WHERE person=?', me.id).map((c) => ({ id: c.id })),
    })
    for (const [k, v] of pending) if (v.expires <= Date.now()) pending.delete(k)
    requireThat(pending.size < 128, 'Try again later', 429)
    const key = id()
    const target =
      input.kind === 'message'
        ? '/messages/' + input.ref + '/purge'
        : input.kind === 'notebook_revision'
        ? '/notebooks/pages/' + input.ref + '/revisions/' + input.version + '/purge'
        : '/documents/' + input.ref + '/revisions/' + input.version + '/purge'
    pending.set(key, {
      input,
      binding,
      path: target,
      actor: me.id,
      session: me.session,
      challenge: options.challenge,
      expires: Date.now() + 120000,
    })
    return { key, impact, options }
  }
  const t = pending.get(b.key)
  requireThat(
    t && t.path === path && t.actor === me.id && t.session === me.session,
    'Check removal again.',
    403,
  )
  pending.delete(b.key)
  requireThat(t.expires > Date.now(), 'Preview expired', 409)
  const c = one('SELECT * FROM credentials WHERE id=? AND person=?', word(b.response?.id, 2048), me.id)
  requireThat(c, 'Use your own passkey', 403)
  const result = await verifyAuthenticationResponse({
    response: b.response,
    expectedChallenge: t.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
    credential: { id: c.id, publicKey: new Uint8Array(c.key), counter: c.counter },
  })
  requireThat(result.verified, 'Verify again', 403)
  return db
    .transaction(() => {
      requireThat(
        t.expires > Date.now() &&
          one(
            'SELECT 1 FROM sessions WHERE id=? AND person=? AND expires>?',
            t.session,
            t.actor,
            Date.now(),
          ) &&
          run(
            'UPDATE credentials SET counter=? WHERE id=? AND person=? AND counter=?',
            result.authenticationInfo.newCounter,
            c.id,
            me.id,
            c.counter,
          ).changes,
        'Verify again',
        409,
      )
      return apply(me.id, t.input, t.binding, b.includeCopies)
    })
    .immediate()
}
