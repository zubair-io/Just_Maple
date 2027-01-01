import { expect, test } from 'bun:test'
import './home'
const { id, run, append } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { search } = await import('../../src/server/memory')
test('a renamed Space searches its prior names without widening scope or dropping other words', () => {
  const actor = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', actor, actor)
  const create = (name: string) =>
    (command(actor, { scope: actor, key: id(), action: 'create', name }) as any).id
  const scope = create('Juniper Grove')
  const rename = (name: string) => command(actor, { scope, key: id(), action: 'rename', name })
  const original = append(actor, scope, 'Juniper Grove approved a pilot')
  append(actor, create('Elsewhere'), 'Juniper Grove pilot excluded')
  append(actor, scope, 'Juniper Valley pilot')
  rename('Carnet')
  append(actor, scope, 'Carnet expenses')
  rename('Livre blanc')
  const recent = append(actor, scope, 'Livre blanc pilot')
  const ids = (q: string) =>
    search(actor, scope, q)
      .map((r) => r.id)
      .sort()
  expect(ids('livre blanc pilot')).toEqual([original, recent].sort())
  expect(ids('Juniper Grove pilot')).toEqual([original, recent].sort())
  expect(ids('Carnet pilot')).toEqual([original, recent].sort())
  expect(ids('Livre pilot')).toEqual([recent])
  expect(ids('Carnet excluded')).toEqual([])
  expect(ids('blanc expenses')).toEqual([])
  const job = id()
  append(actor, scope, 'Which pilot?', job)
  const results = search(actor, scope, 'Livre blanc pilot', job)
  expect(results.find((r) => r.id === original).space).toEqual({
    currentName: 'Livre blanc',
    formerNames: ['Juniper Grove'],
  })
  expect(results.find((r) => r.id === recent).space).toBeUndefined()
  expect(search(actor, scope, 'pilot', job).find((r) => r.id === original).space).toBeUndefined()
})
