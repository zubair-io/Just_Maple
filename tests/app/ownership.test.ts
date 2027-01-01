import { test, expect } from 'bun:test'
import './home'
const { id, run, one } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { offerFor, transfer } = await import('../../src/server/ownership')
const owner = id(),
  editor = id(),
  viewer = id()
for (const actor of [owner, editor, viewer]) run('INSERT INTO people VALUES(?,?,1,NULL)', actor, actor)
function call(actor: string, scope: string, action: string, args: any = {}) {
  return command(actor, { key: id(), scope, action, ...args }) as any
}
function fixture() {
  const space = call(owner, owner, 'create', { name: 'Ownership test' }).id
  run("INSERT INTO members VALUES(?,?,'editor'),(?,?,'viewer')", space, editor, space, viewer)
  const session = id(),
    credential = id(),
    offer = id()
  run('INSERT INTO credentials VALUES(?,?,?,0)', credential, owner, new Uint8Array([1]))
  run('INSERT INTO sessions VALUES(?,?,?,?)', session, owner, credential, Date.now() + 60000)
  run(
    'INSERT INTO offers VALUES(?,?,1,?,?,?,?,?)',
    offer,
    space,
    owner,
    editor,
    Date.now() + 60000,
    session,
    credential,
  )
  return { space, session, credential, offer }
}
test('only participants can see or retract consent', () => {
  const { space, offer } = fixture()
  expect(offerFor(space, owner).id).toBe(offer)
  expect(offerFor(space, editor).id).toBe(offer)
  expect(offerFor(space, viewer)).toBeNull()
  expect(JSON.stringify(snapshot({ active: 1, id: viewer, name: 'Reader' }))).not.toContain(offer)
  expect(() => call(viewer, space, 'withdraw', { id: offer })).toThrow()
  expect(() => call(owner, space, 'leave')).toThrow()
  for (const role of ['editor', 'viewer', 'remove'])
    expect(() => call(owner, space, 'role', { role, person: owner })).toThrow()
  call(owner, space, 'withdraw', { id: offer })
  expect(offerFor(space, editor)).toBeNull()
})
test('session revocation, passkey removal, policy changes and expiry invalidate consent', () => {
  for (const reason of ['session', 'key', 'archive', 'leave', 'expiry']) {
    const { space, session, credential, offer } = fixture()
    if (reason === 'session') run('DELETE FROM sessions WHERE id=?', session)
    if (reason === 'key') run('DELETE FROM credentials WHERE id=?', credential)
    if (reason === 'archive') {
      call(owner, space, 'archive', { epoch: 1 })
      call(owner, space, 'unarchive', { epoch: 2 })
    }
    if (reason === 'leave') call(editor, space, 'leave')
    if (reason === 'expiry') run('UPDATE offers SET expires=0 WHERE id=?', offer)
    expect(offerFor(space, owner)).toBeNull()
    expect(one("SELECT person FROM members WHERE space=? AND role='owner'", space).person).toBe(owner)
  }
})
test('a session or an offer identifier alone cannot complete a transfer', async () => {
  const { space, offer } = fixture()
  const session = id()
  run('INSERT INTO sessions VALUES(?,?,?,?)', session, editor, id(), Date.now() + 60000)
  const me = { id: editor, session }
  const start = await transfer('begin', { scope: space, recipient: editor, epoch: 1, offer }, me, () => {})
  await expect(transfer('finish', { key: start.key }, me, () => {})).rejects.toThrow()
  await expect(transfer('finish', { key: start.key }, me, () => {})).rejects.toThrow()
  expect(offerFor(space, owner).id).toBe(offer)
})
