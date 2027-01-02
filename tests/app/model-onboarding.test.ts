import { expect, test } from 'bun:test'
import './home'
const { id, one, run } = await import('../../src/server/store')
const { command, invalidate, snapshot } = await import('../../src/server/api')
const { connect } = await import('../../src/server/providers')

test('a new account may skip personal model setup and revisit it later', () => {
  const owner = id(), collaborator = id()
  for (const person of [owner, collaborator]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const space = command(owner, { key: id(), scope: owner, action: 'create', name: 'Shared' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", space, collaborator)
  expect(snapshot({ id: owner, active: 1 }).person.modelSetupPending).toBe(true)
  expect(() => command(collaborator, { key: id(), scope: space, action: 'dismissModelSetup' })).toThrow()
  const skip = { key: id(), scope: owner, action: 'dismissModelSetup' }
  command(owner, skip)
  command(owner, skip)
  expect(snapshot({ id: owner, active: 1 }).person.modelSetupPending).toBe(false)
  expect(snapshot({ id: collaborator, active: 1 }).person.modelSetupPending).toBe(true)
  expect(one('SELECT model FROM people WHERE id=?', owner).model).toBeNull()
})

test('selecting a personal model finishes setup without sharing credentials', async () => {
  const owner = id(), collaborator = id()
  for (const person of [owner, collaborator]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const space = command(owner, { key: id(), scope: owner, action: 'create', name: 'Shared' }).id
  run("INSERT INTO members VALUES(?,?,'viewer')", space, collaborator)
  const old = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ data: [{ id: 'test-model' }] })) as typeof fetch
  try {
    await connect(owner, owner, { key: id(), endpoint: 'https://private.example/v1', credential: 'test-key' }, () => invalidate(owner))
    command(owner, { key: id(), scope: owner, action: 'allowance', limit: 100000 })
    command(owner, { key: id(), scope: owner, action: 'model', model: 'test-model' })
    expect(snapshot({ id: owner, active: 1 }).person.modelSetupPending).toBe(false)
    expect(one('SELECT model FROM people WHERE id=?', owner).model).toBe('test-model')
    expect(snapshot({ id: collaborator, active: 1 }).sections.find((s: any) => s.id === space).connection.configured).toBe(false)
  } finally {
    globalThis.fetch = old
  }
})
