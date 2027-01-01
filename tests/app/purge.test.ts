import { expect, test } from 'bun:test'
import './home'
const { id, run, one, access, documentHeads } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { search } = await import('../../src/server/memory')
const { revision } = await import('../../src/server/revisions')
const owner = id(),
  editor = id()
for (const p of [owner, editor]) run('INSERT INTO people VALUES(?,?,1,?)', p, p, 'local')
const cmd = (actor: string, scope: string, action: string, fields: any = {}) =>
  command(actor, { key: id(), scope, action, ...fields }) as any
const scope = cmd(owner, owner, 'create', { name: 'Remove' }).id
run("INSERT INTO members VALUES(?,?,'editor')", scope, editor)
const doc = cmd(editor, scope, 'save', { base: 0, title: 'Manuscript', body: 'TULIP981' }).id
test('a removed head stays removed while a fresh revision can be created', () => {
  const intent = { scope, epoch: access(owner, scope).epoch, kind: 'revision', ref: doc, version: 1 }
  expect(() => plan(editor, intent)).toThrow()
  const p = plan(owner, intent)
  apply(owner, intent, p.binding)
  expect(revision(editor, doc).removed).toBe(true)
  expect(documentHeads(scope)).toEqual([])
  expect(search(editor, scope, 'TULIP981')).toEqual([])
  expect(() => plan(owner, intent)).toThrow()
  cmd(editor, scope, 'save', { id: doc, base: 1, body: 'Fresh text' })
  expect(revision(editor, doc).version).toBe(2)
  expect(() => cmd(owner, scope, 'restore', { id: doc, base: 2, from: 1 })).toThrow()
})
const { plan, apply } = await import('../../src/server/erasure')

test('corrections, source messages, command hashes and active answers cannot return', async () => {
  const { execute } = await import('../../src/server/inference')
  const message = cmd(owner, owner, 'ask', { text: 'Remember my code is ORCHID772' }).message
  const note = one('SELECT * FROM notes WHERE source=?', message)
  cmd(owner, owner, 'note', { id: note.id, version: 1, body: 'Updated code IRIS551' })
  const old = globalThis.fetch
  let finish!: () => void
  const requests: string[] = []
  globalThis.fetch = (async (_: any, init: any) => {
    requests.push(init.body)
    if (requests.length === 1)
      await new Promise<void>((resolve) => {
        finish = resolve
      })
    return Response.json({
      choices: [{ message: { content: requests.length === 1 ? 'IRIS551' : 'Unknown' } }],
      usage: { prompt_tokens: 32, completion_tokens: 4 },
    })
  }) as any
  try {
    const job = cmd(owner, owner, 'ask', { text: 'What is the code?' }).job
    const pending = execute(job, 1)
    expect(requests[0]).toContain('IRIS551')
    const input = { kind: 'message', scope: owner, version: 1, epoch: 1, ref: message }
    const p = plan(owner, input)
    expect(p.impact.decisions).toBe(1)
    apply(owner, input, p.binding)
    finish()
    await pending
    expect(one('SELECT body FROM notes WHERE id=?', note.id).body).toBeNull()
    expect(one('SELECT 1 FROM note_history WHERE note=?', note.id)).toBeNull()
    expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('cancelled')
    expect(
      one('SELECT count(*) n FROM commands WHERE actor=? AND hash IS NULL', owner).n,
    ).toBeGreaterThanOrEqual(3)
    expect(JSON.stringify(snapshot({ id: owner, active: 1 }))).not.toMatch(/ORCHID772|IRIS551/)
    expect(() => cmd(owner, owner, 'ask', { text: 'Explain again', reply: job })).toThrow()
    const again = cmd(owner, owner, 'ask', { text: 'What is the code?' }).job
    await execute(again, 1)
    expect(requests).toHaveLength(2)
    expect(requests[1]).not.toMatch(/ORCHID772|IRIS551/)
  } finally {
    finish?.()
    globalThis.fetch = old
  }
})

test('preview binds impact and scope. Authors cannot purge other members’ work', () => {
  const message = cmd(owner, scope, 'ask', { text: 'COPYSAMPLE72' }).job
  const target = one('SELECT id FROM messages WHERE job=?', message).id
  const intent = { kind: 'message', ref: target, version: 1, scope, epoch: access(owner, scope).epoch }
  expect(() => plan(editor, intent)).toThrow()
  const before = plan(owner, intent)
  cmd(editor, scope, 'save', { base: 0, title: 'Copy', body: 'COPYSAMPLE72' })
  expect(() => apply(owner, intent, before.binding)).toThrow('Impact changed')
  const latest = plan(owner, intent)
  expect(latest.impact.revisions).toBe(1)
  const other = cmd(owner, owner, 'create', { name: 'Elsewhere' }).id
  cmd(owner, other, 'save', { base: 0, title: 'Keep', body: 'COPYSAMPLE72' })
  expect(() => apply(owner, intent, latest.binding)).toThrow('identical copies')
  apply(owner, intent, latest.binding, true)
  expect(search(editor, scope, 'COPYSAMPLE72')).toEqual([])
  expect(search(owner, other, 'COPYSAMPLE72')).toHaveLength(1)
  expect(() => apply(owner, intent, latest.binding)).toThrow()
})

test('removing an exact older decision version preserves the corrected value', () => {
  const s = cmd(owner, owner, 'create', { name: 'History' }).id
  cmd(owner, s, 'note', { body: 'Exact prior version' })
  const { id: note } = one('SELECT id FROM notes WHERE scope=?', s)
  cmd(owner, s, 'note', { id: note, version: 1, body: 'Keep me' })
  const d = cmd(owner, s, 'save', { title: 'Former', body: 'Exact prior version', base: 0 }).id
  const input = { kind: 'revision', ref: d, version: 1, scope: s, epoch: access(owner, s).epoch }
  const p = plan(owner, input)
  expect(p.impact.copies).toBe(1)
  apply(owner, input, p.binding, true)
  expect(one('SELECT body FROM notes WHERE id=?', note).body).toBe('Keep me')
  expect(one('SELECT 1 FROM note_history WHERE note=? AND version=1', note)).toBeNull()
})
