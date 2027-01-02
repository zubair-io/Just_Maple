import { expect, test } from 'bun:test'
import './home'
import { definition } from '../../plugins/sdk/template/plugin'
const { id, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { PluginHost } = await import('../../src/server/plugins')

test('a generated plugin template is inert until registration and a Space grant', () => {
  const owner = id(), viewer = id()
  run('INSERT INTO people VALUES(?,?,1,NULL),(?,?,1,NULL)', owner, 'Owner', viewer, 'Viewer')
  const space = command(owner, { action: 'create', scope: owner,
    key: id(), name: 'Plugin review' }).id
  run("INSERT INTO members VALUES(?,?,'viewer')", space, viewer)
  const host = new PluginHost([definition])
  expect(host.manifest('starter.text').commands).toEqual([
    { name: 'measure', resource: 'text', role: 'viewer', mutates: false },
  ])
  expect(() => host.invoke(viewer, space, 1, 'starter.text', 'measure',
    { text: 'Hello' })).toThrow('not allowed')
  expect(() => host.setGrant(viewer, space, 1, 'starter.text', ['measure']))
    .toThrow()
  expect(host.setGrant(owner, space, 1, 'starter.text', ['measure']).epoch).toBe(2)
  expect(host.invoke(viewer, space, 2, 'starter.text', 'measure',
    { text: 'Hi 👋' })).toEqual({ characters: 4 })
  expect(host.invoke(viewer, space, 2, 'starter.text', 'measure',
    { text: '👋'.repeat(4_000) })).toEqual({ characters: 4_000 })
  expect(() => host.invoke(viewer, space, 2, 'starter.text', 'measure',
    { text: '👋'.repeat(4_001) })).toThrow('Text exceeds the starter limit')
  expect(() => host.invoke(viewer, space, 2, 'starter.text', 'measure',
    { text: 123 })).toThrow('Provide text')
  host.setGrant(owner, space, 2, 'starter.text', [])
  expect(() => host.invoke(viewer, space, 3, 'starter.text', 'measure',
    { text: 'Again' })).toThrow('not allowed')
})
