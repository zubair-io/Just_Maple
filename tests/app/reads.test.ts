import { test, expect } from 'bun:test'
import './home'
const { id, run, one } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const owner = id(),
  reader = id()
for (const person of [owner, reader]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
const send = (actor: string, scope: string, action: string, args: any = {}) =>
  command(actor, { scope, action, key: id(), ...args }) as any
const space = send(owner, owner, 'create', { name: 'Orchard' }).id
const add = () => run("INSERT INTO members VALUES(?,?,'viewer')", space, reader)
const remove = () => send(owner, space, 'role', { person: reader, role: 'remove' })
const ask = (text: string) => send(reader, reader, 'ask', { text })
const answer = (message: string) =>
  snapshot(one('SELECT * FROM people WHERE id=?', reader)).sections![0].messages.find((m) => m.id === message)
    .answer
test('checked document counts never reappear after a new invitation', () => {
  add()
  const { message } = ask('How many documents are in Orchard?')
  expect(answer(message)).toBe('Orchard has 0 documents.')
  remove()
  expect(answer(message)).toBe('Result no longer available')
  add()
  expect(answer(message)).toBe('Result no longer available')
  expect(one('SELECT 1 FROM calls WHERE actor=?', reader)).toBeNull()
  remove()
})
