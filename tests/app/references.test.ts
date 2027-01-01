import { expect, test } from 'bun:test'
import './home'
const { run, id, one } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')

test('personal receipts cannot revive a revoked source even after readmission', () => {
  const owner = id(),
    person = id()
  for (const actor of [owner, person]) run('INSERT INTO people VALUES(?,?,1,NULL)', actor, actor)
  const space = command(owner, { key: id(), scope: owner, action: 'create', name: 'Studio' }).id
  const join = () => run("INSERT INTO members VALUES(?,?,'editor')", space, person)
  join()
  command(owner, { key: id(), scope: space, action: 'model', model: 'local' })
  command(owner, { key: id(), scope: space, action: 'save', title: 'Plan', base: 0, body: 'Protected line' })
  const read = { key: id(), scope: person, action: 'ask', reader: space, text: 'What changed?' }
  const list = command(person, read)
  const follow = { key: id(), scope: person, action: 'ask', reply: list.job, text: 'Expand the first result' }
  const receipt = command(person, follow)
  expect(receipt.job).toBeTruthy()
  expect(command(person, read)).toEqual(list)
  expect(command(person, follow)).toEqual(receipt)
  command(owner, { key: id(), scope: space, action: 'role', person, role: 'remove' })
  const denied = () => {
    expect(() => command(person, follow)).toThrow('no longer available')
    expect(() => command(person, read)).toThrow()
    expect(() => command(person, { ...follow, key: id() })).toThrow('no longer available')
  }
  denied()
  join()
  denied()
  expect(one('SELECT count(*) n FROM jobs WHERE actor=?', person).n).toBe(2)
})
