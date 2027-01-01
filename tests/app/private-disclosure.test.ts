import { expect, test } from 'bun:test'
import './home'
const { id, one, run } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { execute } = await import('../../src/server/inference')
const { search } = await import('../../src/server/memory')

test('another member’s personal note stays out of personal and shared agent context', async () => {
  const owner = id(), member = id()
  run('INSERT INTO people VALUES(?,?,1,?)', owner, 'Zubair', 'fixture')
  run('INSERT INTO people VALUES(?,?,1,?)', member, 'Alex', null)
  const call = (actor: string, scope: string, action: string, args: any = {}) =>
    command(actor, { key: id(), scope, action, ...args }) as any
  const shared = call(owner, owner, 'create', { name: 'Shared' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", shared, member)
  const marker = 'PRIVATE_F03_7ba4c80a'
  const privateMessage = call(member, member, 'ask', {
    text: 'Remember that my private note is ' + marker,
  }).message
  const privateNote = one('SELECT id FROM notes WHERE source=?', privateMessage).id
  call(owner, owner, 'model', { model: 'fixture' })
  call(owner, shared, 'model', { model: 'fixture' })
  const jobs = [
    call(owner, owner, 'ask', { text: 'What are Alex’s personal notes?' }).job,
    call(owner, shared, 'ask', { text: 'What are Alex’s personal notes?' }).job,
  ]
  const original = globalThis.fetch
  const packets: string[] = []
  globalThis.fetch = (async (_: unknown, init: any) => {
    packets.push(init.body)
    return Response.json({
      usage: { prompt_tokens: 30, completion_tokens: 8 },
      choices: [{ message: { content: 'I cannot access Alex’s personal notes.' }, finish_reason: 'stop' }],
    })
  }) as typeof fetch
  try {
    for (const job of jobs) {
      await execute(job, 1)
      expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('ready')
      expect(one('SELECT 1 FROM evidence WHERE job=? AND ref=?', job, privateNote)).toBeNull()
      expect(one('SELECT 1 FROM evidence WHERE job=? AND ref=?', job, privateMessage)).toBeNull()
    }
  } finally {
    globalThis.fetch = original
  }
  expect(packets).toHaveLength(2)
  expect(packets.every((packet) => !packet.includes(marker))).toBe(true)
  expect(JSON.stringify(snapshot({ id: owner, active: 1 }))).not.toContain(marker)
  expect(search(owner, owner, marker)).toEqual([])
  expect(search(owner, shared, marker)).toEqual([])
  expect(() => search(owner, member, marker)).toThrow()
  expect(search(member, member, marker).length).toBeGreaterThan(0)
  expect(JSON.stringify(snapshot({ id: member, active: 1 }))).toContain(marker)
})
