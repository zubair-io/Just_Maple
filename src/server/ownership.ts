import { applyRecovery, checkRecovery } from './succession'
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server'
import { access, all, db, event, id, one, origin, requireThat, run, word } from './store'
import { recordProviderActivity } from './providers'

db.exec(`
CREATE TABLE IF NOT EXISTS offers(
 id TEXT PRIMARY KEY,space TEXT UNIQUE,epoch INTEGER,owner TEXT,recipient TEXT,expires INTEGER,
 session TEXT REFERENCES sessions(id) ON DELETE CASCADE,
 credential TEXT REFERENCES credentials(id) ON DELETE CASCADE);
CREATE TRIGGER IF NOT EXISTS retract_offer AFTER UPDATE OF epoch ON spaces
 BEGIN DELETE FROM offers WHERE space=NEW.id; END;
CREATE TABLE IF NOT EXISTS transfers(
 id TEXT PRIMARY KEY,space TEXT,epoch INTEGER,former TEXT,successor TEXT,at INTEGER);
`)
const rpID = new URL(origin).hostname
const lifetime = 300000
type Intent = {
  actor: string
  session: string
  space: string
  epoch: number
  recipient: string
  recovery?: string
  offer: string
}
const challenges = new Map<string, Intent & { challenge: string; expires: number }>()

export function offerFor(space: string, actor: string) {
  return one(
    `SELECT o.id,o.owner,o.recipient,o.expires,p.name FROM offers o
 JOIN people p ON p.id=o.recipient JOIN sessions s ON s.id=o.session
 WHERE o.space=? AND ? IN (o.owner,o.recipient) AND o.expires>? AND s.expires>?`,
    space,
    actor,
    Date.now(),
    Date.now(),
  )
}
function check(t: Intent) {
  requireThat(
    one('SELECT 1 FROM sessions WHERE id=? AND person=? AND expires>?', t.session, t.actor, Date.now()),
    'Sign in again',
    401,
  )
  if (t.recovery) return checkRecovery(t)
  const s = access(t.actor, t.space, t.offer ? 'editor' : 'owner')
  requireThat(t.space !== t.actor && s.epoch === t.epoch, 'Space changed. Check the current members.', 409)
  const editor = access(t.recipient, t.space, 'editor')
  requireThat(editor.role === 'editor' && t.recipient !== t.space, 'Choose a current Editor', 403)
  const current = offerFor(t.space, t.actor)
  if (t.offer) {
    requireThat(
      current?.id === t.offer && t.actor === t.recipient && current.recipient === t.actor,
      'Offer no longer available',
      409,
    )
    access(current.owner, t.space, 'owner')
  } else requireThat(!current, 'An offer is already pending', 409)
  return current
}
export async function transfer(path: string, b: any, me: any, invalidate: (scope: string) => void) {
  if (path === 'begin') {
    const t = {
      actor: me.id,
      session: me.session,
      space: word(b.scope),
      epoch: b.epoch,
      recipient: word(b.recipient),
      recovery: b.recovery ? word(b.recovery) : undefined,
      offer: b.offer ? word(b.offer) : '',
    }
    check(t)
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      allowCredentials: all('SELECT id FROM credentials WHERE person=?', me.id).map((c) => ({ id: c.id })),
    })
    for (const [k, c] of challenges) if (c.expires <= Date.now()) challenges.delete(k)
    requireThat(challenges.size < 128, 'Try again later', 429)
    const key = id()
    challenges.set(key, { ...t, challenge: options.challenge, expires: Date.now() + lifetime })
    return { key, options }
  }
  requireThat(path === 'finish')
  const t = challenges.get(b.key)
  requireThat(t && t.session === me.session && t.actor === me.id, 'Verify again', 403)
  challenges.delete(b.key)
  requireThat(t.expires > Date.now(), 'Verification expired', 409)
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
  requireThat(result.verified, 'Passkey required', 403)
  return db
    .transaction(() => {
      const current = check(t)
      requireThat(
        t.expires > Date.now() &&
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
      if (t.recovery) applyRecovery(t, invalidate)
      else if (!t.offer) {
        run('DELETE FROM offers WHERE space=?', t.space)
        run(
          'INSERT INTO offers VALUES(?,?,?,?,?,?,?,?)',
          id(),
          t.space,
          t.epoch,
          t.actor,
          t.recipient,
          t.expires,
          t.session,
          c.id,
        )
        event(t.actor, t.space, 'ownership-offered')
      } else {
        requireThat(
          run(
            "UPDATE members SET role='editor' WHERE space=? AND person=? AND role='owner'",
            t.space,
            current.owner,
          ).changes,
        )
        requireThat(
          run(
            "UPDATE members SET role='owner' WHERE space=? AND person=? AND role='editor'",
            t.space,
            t.actor,
          ).changes,
        )
        run(
          'INSERT INTO transfers VALUES(?,?,?,?,?,?)',
          t.offer,
          t.space,
          t.epoch,
          current.owner,
          t.actor,
          Date.now(),
        )
        run('DELETE FROM invitations WHERE space=?', t.space)
        if (one('SELECT 1 FROM provider_shares WHERE space=?', t.space))
          recordProviderActivity(t.actor, t.space, 'transfer')
        run('DELETE FROM provider_shares WHERE space=?', t.space)
        run('UPDATE spaces SET model=NULL WHERE id=?', t.space)
        invalidate(t.space)
        event(t.actor, t.space, 'ownership-changed')
      }
      return {}
    })
    .immediate()
}
