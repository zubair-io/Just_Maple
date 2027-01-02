import { expect, test } from 'bun:test'
import './home'

const { id, run, one } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { codingHost, codeSource, revokeCodeSource } = await import('../../src/server/coding-plugin')

function setup() {
  const owner = id(), editor = id(), viewer = id(), stranger = id(), device = id()
  for (const [person, name] of [[owner, 'Owner'], [editor, 'Editor'], [viewer, 'Viewer'], [stranger, 'Stranger']])
    run('INSERT INTO people VALUES(?,?,1,NULL)', person, name)
  const space = command(owner, { action: 'create', scope: owner, key: id(), name: 'Code team' }).id
  run("INSERT INTO members VALUES(?,?,'editor'),(?,?,'viewer')", space, editor, space, viewer)
  run('INSERT INTO agent_devices(id,person,credential,label,public_key,created) VALUES(?,?,?,?,?,?)',
    device, editor, id(), 'Mac', new TextEncoder().encode(device), Date.now())
  return { owner, editor, viewer, stranger, device, space }
}

test('a repository offer needs the owner-enabled coding plugin and the actor’s registered device', () => {
  const { owner, editor, viewer, stranger, device, space } = setup()
  const offer = { device, root: '/Users/editor/Projects/Maple', repository: 'zubair-io/Maple' }
  expect(() => codingHost.invoke(editor, space, 1, 'coding', 'offer', offer, id())).toThrow('not allowed')
  expect(() => codingHost.setGrant(editor, space, 1, 'coding', ['offer'])).toThrow()
  codingHost.setGrant(owner, space, 1, 'coding', ['offer', 'list'])
  expect(() => codingHost.invoke(viewer, space, 2, 'coding', 'offer', offer, id())).toThrow()
  expect(() => codingHost.invoke(stranger, space, 2, 'coding', 'offer', offer, id())).toThrow()
  expect(() => codingHost.invoke(owner, space, 2, 'coding', 'offer', offer, id())).toThrow('device')
  const key = id()
  const source = codingHost.invoke(editor, space, 2, 'coding', 'offer', offer, key) as any
  expect(codingHost.invoke(editor, space, 2, 'coding', 'offer', offer, key)).toEqual(source)
  expect(codingHost.invoke(viewer, space, 2, 'coding', 'list', {})).toEqual([
    { id: source.id, repository: 'zubair-io/Maple', owner: editor, device: 'Mac' },
  ])
  expect(JSON.stringify(codingHost.invoke(viewer, space, 2, 'coding', 'list', {})))
    .not.toContain('/Users/editor')
  expect(codeSource(editor, source.id).root).toBe(offer.root)
  expect(() => codeSource(owner, source.id)).toThrow()
  expect(() => revokeCodeSource(stranger, source.id)).toThrow()
  expect(() => codingHost.invoke(editor, space, 2, 'coding', 'offer',
    { ...offer, device: id() }, id())).toThrow('device')
})

test('revocation, membership loss and Space epoch changes fence repository authority', () => {
  const { owner, editor, device, space } = setup()
  codingHost.setGrant(owner, space, 1, 'coding', ['offer', 'list'])
  const offer = { device, root: '/Volumes/Work/Maple', repository: 'zubair-io/Maple' }
  const first = codingHost.invoke(editor, space, 2, 'coding', 'offer', offer, id()) as any
  revokeCodeSource(editor, first.id)
  expect(() => codeSource(editor, first.id)).toThrow('unavailable')
  const second = codingHost.invoke(editor, space, 2, 'coding', 'offer', offer, id()) as any
  run('DELETE FROM members WHERE space=? AND person=?', space, editor)
  expect(() => codeSource(editor, second.id)).toThrow()
  run("INSERT INTO members VALUES(?,?,'editor')", space, editor)
  run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', space)
  expect(() => codeSource(editor, second.id)).toThrow('changed')
  const renewed = codingHost.invoke(editor, space, 3, 'coding', 'offer', offer, id()) as any
  run('UPDATE agent_devices SET revoked=? WHERE id=?', Date.now(), device)
  expect(() => codeSource(editor, renewed.id)).toThrow('Device unavailable')
  expect(one('SELECT revoked FROM code_sources WHERE id=?', first.id).revoked).toBeNumber()
})

test('repository grants reject paths and names that could change command meaning', () => {
  const { owner, editor, device, space } = setup()
  codingHost.setGrant(owner, space, 1, 'coding', ['offer'])
  for (const root of ['/', 'relative/path', '/Users/editor/../admin', '/Users/editor//Maple', '/Users/editor/Maple\nother'])
    expect(() => codingHost.invoke(editor, space, 2, 'coding', 'offer',
      { device, root, repository: 'zubair-io/Maple' }, id())).toThrow()
  for (const repository of ['https://github.com/zubair-io/Maple', 'zubair-io/Maple.git',
    'zubair-io/..', 'a/b; rm -rf ~'])
    expect(() => codingHost.invoke(editor, space, 2, 'coding', 'offer',
      { device, root: '/Users/editor/Maple', repository }, id())).toThrow()
})
