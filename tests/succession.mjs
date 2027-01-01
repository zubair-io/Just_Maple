import { existsSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
export async function trial({ a, b, nav, click, see, field, option, shot, authenticators }) {
  const read = async (p) =>
    p.evaluate(async () =>
      (
        await fetch('/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      ).json(),
    )
  const notebooks = async (p) => (await read(p)).sections.find((s) => s.name === 'Notebooks')
  const { id: scope } = await notebooks(a)
  await option(a, 'Signed-in devices')
  await field(a, 'Passkey name', 'Backup')
  await click(a, 'Add passkey')
  await see(a, 'Choose another authenticator')
  const { cdp, authenticatorId } = authenticators.get(a)
  await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId })
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  await click(a, 'Create backup passkey')
  await see(a, 'Remove passkey')
  await nav(a, 'Notebooks')
  await option(a, 'People')
  await a.getByText('Owner recovery', { exact: true }).click()
  await click(a, 'Name Alex as successor')
  await see(a, 'Remove successor')
  assert.equal((await notebooks(a)).recovery.editor, (await read(b)).person.id)
  await nav(b, 'Notebooks')
  await click(b, 'Accept nomination')
  await see(b, 'You are the successor')
  assert.equal((await notebooks(a)).recovery.accepted, true)
  const dir = process.env.JM_DATA
  assert.match(dir, /\/\.local\/trial\.[a-zA-Z0-9]+$/)
  const solo = (await read(a)).sections.find((s) => s.name === 'Maple').id
  writeFileSync(dir + '/loss', scope + '\n' + solo + '\n')
  writeFileSync(dir + '/restart', '')
  for (let i = 0; i < 140 && !existsSync(dir + '/restarted'); i++) await a.waitForTimeout(150)
  assert.ok(existsSync(dir + '/restarted'))
  await Promise.all([a.reload(), b.reload()])
  await see(b, 'Owner access lost')
  await nav(b, 'Notebooks')
  await see(b, 'Check recovery window')
  const before = await notebooks(b)
  assert.equal(before.archived, 1)
  assert.equal(before.recovery.canClaim, false)
  assert.equal(before.model, null)
  const soloSpace = (await read(a)).sections.find((s) => s.id === solo)
  assert.equal(soloSpace.recovery.editor, null)
  await nav(a, 'Maple')
  await click(a, 'Veto recovery')
  await see(a, 'This Space is read-only')
  await shot(b, 'owner-loss')
  const db = new DatabaseSync(dir + '/app.sqlite')
  // Advance just the disposable fixture's start date, never the host clock.
  assert.equal(
    db
      .prepare('UPDATE loss_cases SET opened=opened-?,ready=ready-?,expires=expires-? WHERE id=?')
      .run(...Array(3).fill(73 * 3600000), before.recovery.id).changes,
    1,
  )
  db.close()
  await click(b, 'Check recovery window')
  let signed
  b.on('request', (r) => {
    if (r.url().endsWith('/transfer/finish')) signed = r.postDataJSON()
  })
  await click(b, 'Verify and take ownership')
  await see(b, 'Invite someone')
  assert.ok(signed)
  const replay = await b.evaluate(
    async (data) =>
      (
        await fetch('/transfer/finish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
      ).status,
    signed,
  )
  assert.equal(replay, 403)
  assert.equal((await notebooks(b)).role, 'owner')
  assert.equal((await notebooks(b)).model, null)
  assert.equal((await notebooks(b)).docs[0].title, 'Acceptance checklist')
  assert.equal(await notebooks(a), undefined)
  assert.equal((await read(a)).person.name, 'Zubair')
  assert.doesNotMatch(JSON.stringify(await read(b)), /JK-774/)
  console.log(
    'X09 virtual passkeys. Offline loss, no-successor freeze, veto, notice and delayed successor passed. Former owner lost only the shared grant.',
  )
}
