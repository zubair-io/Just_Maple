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

test('a Viewer counts a pinned Unicode revision privately without a model or another Space', () => {
  add()
  const title = 'Packing list'
  const doc = send(owner, space, 'save', {
    base: 0,
    title,
    body: '## Café e\u0301lan 🌲\nDon’t re-check 42 items.',
  }).id
  const request = {
    scope: reader,
    key: id(),
    action: 'ask',
    text: 'How many words are in Packing list in Orchard?',
  }
  const { message } = command(reader, request) as any
  expect(answer(message)).toBe('Orchard · Packing list · revision 1 · 7 words')
  expect(one('SELECT document,revision,value FROM read_receipts WHERE message=?', message)).toEqual({
    document: doc,
    revision: 1,
    value: 7,
  })
  send(owner, space, 'save', { id: doc, base: 1, title, body: 'New' })
  expect(command(reader, request)).toEqual({ message })
  expect(answer(message)).toContain('revision 1')
  expect(answer(ask('Count the words in Orchard').message)).toBe(
    'Orchard · Packing list · revision 2 · 1 word',
  )
  expect(one('SELECT 1 FROM messages WHERE scope=?', space)).toBeNull()
  expect(one('SELECT 1 FROM jobs WHERE actor=?', reader)).toBeNull()
  remove()
  expect(answer(message)).toBe('Result no longer available')
  expect(one('SELECT 1 FROM read_receipts WHERE message=?', message)).toBeNull()
})

test('independent checker rejects stale, swapped and fabricated counts', async () => {
  const { words } = await import('../../src/server/reads/words')
  const other = send(owner, owner, 'create', { name: 'Juniper' }).id
  const save = (title: string, body: string) => send(owner, other, 'save', { base: 0, title, body }).id
  const doc = save('Brief', '🌱 co-op\n\nIt’s 2027.')
  const second = save('Plan', 'A B C D')
  const input = { scope: other, name: 'Juniper', alias: 'Juniper', clause: 'Word count for Brief' }
  const result = words.execute(input)!
  expect(result).toEqual({ document: doc, revision: 1, value: 4 })
  expect(words.verify(input, { ...result, document: second })).toBeNull()
  expect(words.verify(input, { ...result, value: 5 })).toBeNull()
  send(owner, other, 'save', { id: doc, base: 1, body: 'A B C D' })
  expect(words.verify(input, result)).toBeNull()
  save('Brief', 'Same title')
  expect(words.execute(input)).toBeNull()
  const { message } = send(owner, other, 'ask', { text: 'Count the words in Brief' })
  expect(one('SELECT answer FROM messages WHERE id=?', message).answer).toContain('No work has started')
  expect(one('SELECT 1 FROM read_receipts WHERE message=?', message)).toBeNull()
})

test('a compound request retains the count without leaking the Space into the personal model', () => {
  const s = send(owner, owner, 'create', { name: 'Hawthorn' }).id
  send(owner, s, 'save', { base: 0, title: 'Brief', body: 'Private source marker' })
  const { job } = send(owner, owner, 'ask', {
    text: 'How many words in Hawthorn? What is the capital of France?',
  })
  const row = one('SELECT source,prompt,inputs FROM jobs WHERE id=?', job)
  expect(row.source).toBe(owner)
  expect(row.prompt).toBe('What is the capital of France?')
  expect(JSON.parse(row.inputs).docs).toEqual([])
  expect(one('SELECT answer FROM messages WHERE job=?', job).answer).toContain('3 words')
  const combined = send(owner, owner, 'ask', { text: 'Count words in Hawthorn and review Hawthorn.' })
  expect(one('SELECT source,kind FROM jobs WHERE id=?', combined.job)).toEqual({ source: s, kind: 'review' })
  expect(one('SELECT answer FROM messages WHERE job=?', combined.job).answer).toContain('3 words')
  for (const text of [
    '“Count words in Hawthorn”',
    'Count words in Hawthorn unless I stop',
    'Count words in Hawthorn and delete it',
  ]) {
    const { message } = send(owner, owner, 'ask', { text })
    expect(message).toBeTruthy()
    expect(one('SELECT 1 FROM read_receipts WHERE message=?', message)).toBeNull()
  }
})

test('word count respects a renamed Space and leaves a large source untouched', () => {
  const s = send(owner, owner, 'create', { name: 'Ash' }).id
  const body = 'L’été 2042 📝\n'.repeat(40000)
  const doc = send(owner, s, 'save', { base: 0, title: 'Journal', body }).id
  send(owner, s, 'rename', { name: 'Elm' })
  const { message } = send(owner, owner, 'ask', { text: 'What is the word count for Journal in Ash?' })
  expect(one('SELECT answer FROM messages WHERE id=?', message).answer).toBe(
    'Elm · Journal · revision 1 · 80000 words',
  )
  expect(one('SELECT head FROM documents WHERE id=?', doc).head).toBe(1)
  expect(one('SELECT count(*) n FROM revisions WHERE doc=?', doc).n).toBe(1)
  expect(one('SELECT 1 FROM calls WHERE actor=?', owner)).toBeNull()
})
