import { test, expect } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
process.env.JM_DATA = mkdtempSync(tmpdir() + '/jm-test-')
const { run, one, id, access, documentHeads } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { verifyFindings } = await import('../../src/server/work')
const a = id(),
  b = id()
for (const actor of [a, b]) run('INSERT INTO people VALUES(?,?,1,?)', actor, actor, 'local')
function call(actor: string, scope: string, action: string, data: any = {}): any {
  return command(actor, { key: id(), scope, action, ...data })
}
const src = call(a, a, 'create', { name: 'Maple' }).id
const dest = call(a, a, 'create', { name: 'Notebooks' }).id
run('INSERT INTO members VALUES(?,?,?)', dest, b, 'viewer')
call(a, src, 'model', { model: 'local' })
call(a, src, 'save', { base: 0, title: 'Spec', body: 'Private marker.' })
test('Viewer cannot write, query private records or elevate', () => {
  expect(() => call(b, dest, 'save', { base: 0, title: 'Bypass', body: 'x' })).toThrow()
  expect(() => call(b, dest, 'role', { person: b, role: 'editor' })).toThrow()
  expect(() => access(b, src)).toThrow()
})
test('a count cannot swallow the remaining review and transfer', () => {
  const { job } = call(a, a, 'ask', {
    text: 'Review the Maple requirements. Put the missing tests in Notebooks. How many documents are in Maple?',
  })
  const j = one('SELECT * FROM jobs WHERE id=?', job)
  expect(j.detail).toContain('1 document')
  expect(j.target).toBe(dest)
  expect(j.state).toBe('queued')
  expect(() => verifyFindings({ findings: [{ item: 'A', quote: 'invented' }] }, documentHeads(src))).toThrow()
})
test('approved copy preserves concurrent edit and hides private source', () => {
  call(a, dest, 'role', { person: b, role: 'editor' })
  const { job } = call(a, a, 'ask', { text: 'Review Maple and copy the tests to Notebooks.' })
  const findings = verifyFindings(
    {
      findings: [
        { quote: 'Private marker.', item: 'Approved test' },
        { quote: 'Private marker.', item: 'Hidden test' },
      ],
    },
    documentHeads(src),
  )
  run("UPDATE jobs SET findings=?,state='waiting' WHERE id=?", JSON.stringify(findings), job)
  const doc = one('SELECT doc FROM jobs WHERE id=?', job).doc
  call(b, dest, 'save', { id: doc, base: 0, title: 'Acceptance checklist', body: 'Alex edit' })
  expect(() => call(a, a, 'share', { id: job, generation: 0, anchors: [1] })).toThrow()
  expect(call(a, a, 'share', { id: job, generation: 1, anchors: [1] }).conflict).toBeTrue()
  expect(() => call(a, a, 'share', { id: job, generation: 1, anchors: [2] })).toThrow()
  expect(JSON.stringify(snapshot({ id: b, active: 1 }))).not.toMatch(/Private marker|Hidden test/)
  const receipt = call(b, dest, 'resolve', { id: job, base: 1 })
  expect(receipt.version).toBe(2)
  expect(documentHeads(dest)[0].body).toBe('Alex edit\n\n- [ ] Approved test')
  expect(() => call(b, dest, 'resolve', { id: job, base: 1 })).toThrow()
})
test('replay after removal cannot restore access', () => {
  const key = id()
  const data = { key, title: 'New', body: 'Notes', base: 0 }
  const result = call(b, dest, 'save', data)
  expect(call(b, dest, 'save', data)).toEqual(result)
  expect(() => call(b, dest, 'save', { ...data, body: 'different' })).toThrow()
  call(a, dest, 'role', { person: b, role: 'remove' })
  expect(() => call(b, dest, 'save', data)).toThrow()
})
test('a delayed send cannot cross identities or a membership change', () => {
  const space = call(a, a, 'create', { name: 'Shared' }).id
  const epoch = access(a, space).epoch
  expect(() => call(a, space, 'ask', { text: 'Only for A', person: b, epoch })).toThrow()
  run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', space)
  expect(() => call(a, space, 'ask', { text: 'Only for A', person: a, epoch })).toThrow()
  expect(one('SELECT id FROM messages WHERE scope=?', space)).toBeNull()
})
test('personal memory keeps its source and handles a lost response exactly once', () => {
  const key = id()
  const request = { text: 'Remember that our new name is Transit', key }
  const first = call(a, a, 'ask', request)
  expect(call(a, a, 'ask', request)).toEqual(first)
  const note = one('SELECT * FROM notes WHERE source=?', first.message)
  expect(note.body).toBe('our new name is Transit')
  expect(() => call(b, a, 'forget', { id: note.id })).toThrow()
  call(a, a, 'forget', { id: note.id })
  expect(one('SELECT body FROM notes WHERE id=?', note.id).body).toBeNull()
  expect(one('SELECT text FROM messages WHERE id=?', first.message).text).toBe(request.text)
})

const { search, versions } = await import('../../src/server/memory')
const { execute } = await import('../../src/server/inference')
async function capture(job: string) {
  const old = globalThis.fetch
  let request: any
  try {
    globalThis.fetch = (async (_: unknown, init: any) => {
      request = JSON.parse(init.body)
      return Response.json({ choices: [{ message: { content: 'Derived answer' } }] })
    }) as any
    await execute(job, 1)
    const result = one('SELECT state,detail FROM jobs WHERE id=?', job)
    expect(result.state, result.detail).toBe('ready')
    return JSON.parse(request.messages[1].content)
  } finally {
    globalThis.fetch = old
  }
}
test('older messages survive 10k turns, corrections and forget suppress original and derived context', async () => {
  const { append, db } = await import('../../src/server/store')
  const person = id()
  run('INSERT INTO people VALUES(?,?,1,?)', person, 'Test', 'local')
  append(person, person, 'The canopy opens in June')
  append(b, b, 'The canopy opens in September')
  db.transaction(() => {
    for (let i = 0; i < 10000; i++) append(person, person, 'Unrelated ' + i)
  })()
  const { message } = call(person, person, 'ask', { text: 'Remember that Skylight is green' })
  const n = one('SELECT id FROM notes WHERE source=?', message)
  const first = call(person, person, 'ask', { text: 'When does the canopy open?' })
  const packet = await capture(first.job)
  expect(packet.retrieved.map((x: any) => x.text)).toEqual(['The canopy opens in June'])
  expect(packet.notes[0].body).toBe('Skylight is green')
  const child = call(person, person, 'ask', { reply: first.job, text: 'Explain' })
  await capture(child.job)
  call(person, person, 'note', { id: n.id, version: 1, body: 'Skylight is purple' })
  expect(() => call(person, person, 'note', { id: n.id, version: 1, body: 'stale' })).toThrow()
  expect(versions(person, person, n.id)).toHaveLength(2)
  expect(() => call(person, person, 'ask', { reply: child.job, text: 'Explain' })).toThrow()
  const updated = await capture(call(person, person, 'ask', { text: 'What colour?' }).job)
  expect(JSON.stringify(updated)).not.toMatch(/green|Derived answer/)
  expect(updated.notes[0].body).toContain('purple')
  call(person, person, 'forget', { id: n.id, version: 2 })
  expect(one('SELECT * FROM note_history WHERE note=?', n.id)).toBeNull()
  expect(search(person, person, 'Skylight')).toEqual([])
  expect(one('SELECT text FROM messages WHERE id=?', message).text).toContain('green')
  const after = await capture(call(person, person, 'ask', { text: 'What colour?' }).job)
  expect(JSON.stringify(after)).not.toMatch(/Skylight|Derived answer/)
})
test('renames, ambiguous names, model change, reorder and access loss preserve the original boundary', async () => {
  const space = call(a, a, 'create', { name: 'Birches' }).id
  call(a, space, 'model', { model: 'first' })
  const doc = call(a, space, 'save', { base: 0, title: 'Short', body: 'one two' })
  run("INSERT INTO members VALUES(?,?,'viewer')", space, b)
  const { job } = call(b, b, 'ask', { text: 'Review Birches' })
  const items = verifyFindings(
    {
      findings: [
        { quote: 'one', item: 'First test' },
        { quote: 'two', item: 'Second test' },
      ],
    },
    documentHeads(space),
  )
  run("UPDATE jobs SET state='ready',findings=? WHERE id=?", JSON.stringify(items), job)
  call(a, space, 'rename', { name: 'Woodland' })
  expect(call(b, b, 'ask', { text: 'How many documents in Birches?' }).message).toBeTruthy()
  call(b, b, 'create', { name: 'Birches' })
  expect(() => call(b, b, 'ask', { text: 'Review Birches' })).toThrow('Select the intended Space')
  call(a, space, 'model', { model: 'second' })
  call(a, space, 'save', { ...doc, base: 1, title: 'Short', body: 'two one' })
  const follow = call(b, b, 'ask', { text: 'Expand the second finding', reply: job })
  const packet = await capture(follow.job)
  expect(packet.referencedResult).toEqual([{ ...items[1], outdated: true }])
  expect(packet.documents).toEqual([])
  expect(one('SELECT model FROM jobs WHERE id=?', follow.job).model).toBe('second')
  call(a, space, 'role', { person: b, role: 'remove' })
  expect(() => search(b, space, 'two')).toThrow()
  run("INSERT INTO members VALUES(?,?,'viewer')", space, b)
  expect(() => call(b, b, 'ask', { text: 'Expand the second finding', reply: job })).toThrow()
})
