import { test, expect } from 'bun:test'
import './home'
const { run, one, id } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const actor = id(),
  other = id()
for (const key of [actor, other]) run('INSERT INTO people VALUES(?,?,1,?)', key, key, 'local')
function setup(name: string, owner = actor) {
  const scope = command(owner, { action: 'create', scope: owner, key: id(), name }).id
  command(owner, { scope, key: id(), action: 'model', model: 'local' })
  command(owner, { scope, key: id(), action: 'save', base: 0, title: 'Plan', body: 'one two' })
  return scope
}
function choose(b: any) {
  try {
    command(actor, b)
  } catch (e: any) {
    expect(e.message).toContain('Select the intended Space')
    expect(e.choice).toBeDefined()
    return e.choice
  }
  throw Error('Ambiguity was ignored')
}
test('duplicate destinations preserve the entire request and bind exactly one authorized target', () => {
  const source = setup('Kitchen'),
    first = setup('Garden'),
    second = setup('Garden')
  setup('Garden', other)
  const req = {
    key: id(),
    scope: actor,
    action: 'ask',
    text: 'Review Kitchen and put the missing tests in Garden',
  }
  const choice = choose(req)
  expect(choice.slot).toBe('target')
  expect(choice.options.map((s: any) => s.id)).toEqual([first, second])
  expect(one('SELECT 1 FROM commands WHERE id=?', req.key)).toBeNull()
  expect(one('SELECT 1 FROM jobs WHERE source=?', source)).toBeNull()
  expect(one('SELECT 1 FROM messages WHERE scope=?', actor)).toBeNull()
  const selected = { ...req, bindings: { target: { ...choice.options[1], source: choice.source } } }
  const { job } = command(actor, selected)
  expect(command(actor, selected).job).toBe(job)
  expect(one('SELECT source,target FROM jobs WHERE id=?', job)).toEqual({ source, target: second })
  expect(() =>
    command(actor, { ...req, key: id(), bindings: { target: { ...choice.options[1], id: source } } }),
  ).toThrow()
})
test('an old name asks once, even after reconnect, and a lost grant cannot silently retarget', () => {
  const original = setup('Birch')
  command(actor, { scope: original, key: id(), action: 'rename', name: 'Forest' })
  const alias = { scope: actor, key: id(), action: 'ask', text: 'How many documents in Birch?' }
  expect(command(actor, alias).message).toBeTruthy()
  const duplicate = setup('Birch')
  const req = { ...alias, key: id() }
  const choice = choose(req)
  expect(choice.slot).toBe('source')
  expect(choice.options[0].name).toBe('Forest')
  const bound = { ...req, bindings: { source: choice.options[1] } }
  command(actor, {
    scope: duplicate,
    key: id(),
    action: 'archive',
    epoch: one('SELECT epoch FROM spaces WHERE id=?', duplicate).epoch,
  })
  expect(() => command(actor, bound)).toThrow()
  expect(one('SELECT 1 FROM commands WHERE id=?', req.key)).toBeNull()
  command(actor, {
    scope: duplicate,
    key: id(),
    action: 'unarchive',
    epoch: one('SELECT epoch FROM spaces WHERE id=?', duplicate).epoch,
  })
  expect(() => command(actor, bound)).toThrow()
})

test('selecting a duplicate for an ordinary private question uses that Space as the reader', () => {
  setup('Calendar')
  const selected = setup('Calendar')
  const req = { key: id(), scope: actor, action: 'ask', text: 'What changed in Calendar?' }
  const choice = choose(req)
  const { job } = command(actor, { ...req, bindings: { source: choice.options[1] } })
  expect(one('SELECT scope,source FROM jobs WHERE id=?', job)).toEqual({ scope: actor, source: selected })
})

test('a viewer may read but cannot resolve a transfer into a read-only destination', () => {
  const source = setup('Warehouse')
  const readOnly = setup('Depot', other)
  run("INSERT INTO members VALUES(?,?,'viewer')", readOnly, actor)
  setup('Depot')
  const req = {
    key: id(),
    scope: actor,
    action: 'ask',
    text: 'Review Warehouse and put missing tests in Depot',
  }
  const choice = choose(req)
  const target = { ...choice.options.find((o: any) => o.id === readOnly), source: choice.source }
  expect(() => command(actor, { ...req, bindings: { target } })).toThrow('Insufficient permissions')
  expect(one('SELECT 1 FROM jobs WHERE source=?', source)).toBeNull()
})
