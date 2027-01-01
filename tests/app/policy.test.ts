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
