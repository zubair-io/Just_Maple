import { expect, test } from 'bun:test'
import './home'
const { id, one, run, access } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')

test('archive and restore require explicit current intent, even with distinct command IDs', () => {
  const owner = id(),
    editor = id()
  for (const actor of [owner, editor]) run('INSERT INTO people VALUES(?,?,1,NULL)', actor, actor)
  const scope = command(owner, { key: id(), scope: owner, action: 'create', name: 'Test' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", scope, editor)
  const before = access(owner, scope).epoch
  const request = { key: id(), scope, action: 'archive', epoch: before }
  command(owner, request)
  command(owner, request)
  expect(() => command(owner, { ...request, key: id() })).toThrow()
  const archived = access(owner, scope)
  expect(archived.archived).toBe(1)
  expect(archived.epoch).toBe(before + 1)
  const restore = { ...request, key: id(), action: 'unarchive', epoch: archived.epoch }
  expect(() => command(editor, restore)).toThrow()
  expect(() => command(owner, { ...restore, epoch: undefined })).toThrow()
  expect(() => command(owner, { ...request, key: id(), epoch: archived.epoch })).toThrow()
  command(owner, restore)
  expect(access(owner, scope).archived).toBe(0)
  const delayed = { key: id(), scope, action: 'save', base: 0, title: 'Late', body: 'Stale', epoch: before }
  expect(() => command(editor, delayed)).toThrow()
  expect(() => command(editor, { ...delayed, epoch: undefined })).toThrow()
  expect(command(editor, { ...delayed, epoch: access(editor, scope).epoch }).version).toBe(1)
  expect(() => command(owner, { ...request, key: id() })).toThrow()
  command(owner, { ...request, key: id(), epoch: access(owner, scope).epoch })
  expect(() => command(owner, { ...restore, key: id() })).toThrow()
  command(owner, restore)
  expect(one('SELECT archived FROM spaces WHERE id=?', scope).archived).toBe(1)
})
