import { expect, test } from 'bun:test'
import './home'
const { id, one, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { PluginHost } = await import('../../src/server/plugins')

function setup() {
  const owner = id(), editor = id(), viewer = id()
  for (const [person, name] of [[owner, 'Owner'], [editor, 'Editor'], [viewer, 'Viewer']])
    run('INSERT INTO people VALUES(?,?,1,NULL)', person, name)
  const space = command(owner, { action: 'create', scope: owner, key: id(), name: 'Plugin team' }).id
  run("INSERT INTO members VALUES(?,?,'editor'),(?,?,'viewer')", space, editor, space, viewer)
  return { owner, editor, viewer, space }
}

function host(version = 1) {
  let writes = 0
  const plugin = new PluginHost([{ manifest: {
    id: 'sample.notes', version, resources: ['note'], commands: [
      { name: 'read', resource: 'note', role: 'viewer', mutates: false },
      { name: 'write', resource: 'note', role: 'editor', mutates: true },
    ],
  }, handlers: {
    read: ({ space }, input) => one('SELECT COUNT(*) n FROM plugin_test_notes WHERE space=?', space).n,
    write: ({ actor, space }, input: any) => {
      writes++
      run('INSERT INTO plugin_test_notes VALUES(?,?,?)', space, actor, input.text)
      return { writes }
    },
  } }])
  return { plugin, writes: () => writes }
}

run('CREATE TABLE IF NOT EXISTS plugin_test_notes(space TEXT,actor TEXT,text TEXT)')

test('a Space owner grants declared commands and duplicate writes return one result', () => {
  const { owner, editor, viewer, space } = setup()
  const { plugin, writes } = host()
  expect(() => plugin.invoke(viewer, space, 1, 'sample.notes', 'read', {})).toThrow('not allowed')
  expect(() => plugin.setGrant(editor, space, 1, 'sample.notes', ['read'])).toThrow()
  expect(() => plugin.setGrant(owner, space, 1, 'sample.notes', ['unknown'])).toThrow('Unknown')
  expect(plugin.setGrant(owner, space, 1, 'sample.notes', ['read', 'write']).epoch).toBe(2)
  expect(one("SELECT actor,commands FROM plugin_grant_changes WHERE space=? AND plugin='sample.notes'", space))
    .toEqual(expect.objectContaining({ actor: owner, commands: '["read","write"]' }))
  expect(plugin.invoke(viewer, space, 2, 'sample.notes', 'read', {})).toBe(0)
  expect(one("SELECT COUNT(*) n FROM events WHERE scope=? AND kind='plugin:sample.notes.read'", space).n).toBe(0)
  expect(() => plugin.invoke(viewer, space, 2, 'sample.notes', 'write', { text: 'No' }, id()))
    .toThrow('Insufficient permissions')
  const operation = id()
  expect(plugin.invoke(editor, space, 2, 'sample.notes', 'write', { text: 'One' }, operation))
    .toEqual({ writes: 1 })
  expect(plugin.invoke(editor, space, 2, 'sample.notes', 'write', { text: 'One' }, operation))
    .toEqual({ writes: 1 })
  expect(writes()).toBe(1)
  expect(one("SELECT COUNT(*) n FROM events WHERE scope=? AND kind='plugin:sample.notes.write'", space).n).toBe(1)
  expect(plugin.invoke(viewer, space, 2, 'sample.notes', 'read', {})).toBe(1)
  expect(() => plugin.invoke(editor, space, 2, 'sample.notes', 'write', { text: 'Different' }, operation))
    .toThrow('Operation ID belongs')
})

test('revocation fences a worker retry and removed members cannot replay an action', () => {
  const { owner, editor, space } = setup()
  const { plugin, writes } = host()
  plugin.setGrant(owner, space, 1, 'sample.notes', ['write'])
  const operation = id()
  plugin.invoke(editor, space, 2, 'sample.notes', 'write', { text: 'First' }, operation)
  plugin.setGrant(owner, space, 2, 'sample.notes', [])
  expect(() => plugin.invoke(editor, space, 2, 'sample.notes', 'write', { text: 'First' }, operation))
    .toThrow('Space changed')
  expect(() => plugin.invoke(editor, space, 3, 'sample.notes', 'write', { text: 'First' }, operation))
    .toThrow('not allowed')
  plugin.setGrant(owner, space, 3, 'sample.notes', ['write'])
  expect(() => plugin.invoke(editor, space, 4, 'sample.notes', 'write', { text: 'First' }, operation))
    .toThrow('Operation ID belongs')
  run('DELETE FROM members WHERE space=? AND person=?', space, editor)
  expect(() => plugin.invoke(editor, space, 4, 'sample.notes', 'write', { text: 'First' }, operation))
    .toThrow()
  expect(writes()).toBe(1)
})

test('a changed manifest requires a new owner grant', () => {
  const { owner, editor, space } = setup()
  const first = host(1).plugin
  first.setGrant(owner, space, 1, 'sample.notes', ['write'])
  const second = host(2).plugin
  expect(() => second.invoke(editor, space, 2, 'sample.notes', 'write', { text: 'No' }, id()))
    .toThrow('not allowed')
  second.setGrant(owner, space, 2, 'sample.notes', ['write'])
  expect(second.invoke(editor, space, 3, 'sample.notes', 'write', { text: 'Yes' }, id()))
    .toEqual({ writes: 1 })
})

test('invalid manifests cannot register undeclared handlers or resources', () => {
  expect(() => new PluginHost([{ manifest: {
    id: 'bad', version: 1, resources: ['note'], commands: [
      { name: 'write', resource: 'other', role: 'editor', mutates: true },
    ],
  }, handlers: { write: () => ({}) } }])).toThrow('Invalid plugin command')
  expect(() => new PluginHost([{ manifest: {
    id: 'bad', version: 1, resources: ['note'], commands: [
      { name: 'write', resource: 'note', role: 'viewer', mutates: true },
    ],
  }, handlers: { write: () => ({}) } }])).toThrow('Invalid plugin command')
})

test('a manifest cannot gain commands after registration', () => {
  const commands: import('../../src/server/plugins').PluginCommand[] = [
    { name: 'read', resource: 'note', role: 'viewer', mutates: false },
  ]
  const manifest = { id: 'stable', version: 1, resources: ['note'], commands }
  const plugin = new PluginHost([{ manifest, handlers: { read: () => ({}) } }])
  commands.push({ name: 'write', resource: 'note', role: 'editor', mutates: true })
  expect(plugin.manifest('stable').commands.map((command) => command.name)).toEqual(['read'])
})
