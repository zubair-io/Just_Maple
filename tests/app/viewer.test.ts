import { expect, test } from 'bun:test'
import './home'
const { id, one, run, access } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { execute } = await import('../../src/server/inference')
const { search } = await import('../../src/server/memory')
const { viewerReads } = await import('../../src/server/viewer')
const owner = id(),
  viewer = id(),
  other = id()
for (const actor of [owner, viewer, other])
  run('INSERT INTO people VALUES(?,?,1,?)', actor, actor, 'personal')
const cmd = (actor: string, scope: string, action: string, args = {}) =>
  command(actor, { key: id(), scope, action, ...args }) as any
const space = cmd(owner, owner, 'create', { name: 'Papers' }).id
cmd(owner, space, 'model', { model: 'local' })
const doc = cmd(owner, space, 'save', { base: 0, title: 'Draft', body: 'Hyacinth flowers' }).id
run("INSERT INTO members VALUES(?,?,'viewer'),(?,?,'viewer')", space, viewer, space, other)
const info = (id: string) => snapshot({ id, active: 1 }).sections.find((s: any) => s.id === space)
test('a Viewer has a private per-Space quota, independent of personal spending', async () => {
  expect(info(viewer).viewerReads?.remaining).toBe(20)
  expect(info(owner).viewerReads).toBeUndefined()
  for (const limit of [-1, 21, 0.5, '1']) expect(() => cmd(owner, space, 'viewerLimit', { limit })).toThrow()
  expect(() => cmd(viewer, space, 'viewerLimit', { limit: 1 })).toThrow()
  cmd(owner, space, 'viewerLimit', { limit: 1 })
  const previous = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return Response.json({
      choices: [{ message: { content: 'Flowers' } }],
      usage: { prompt_tokens: 14, completion_tokens: 4 },
    })
  }) as any
  try {
    const ask = (reply?: string) =>
      cmd(viewer, viewer, 'ask', { reader: space, text: 'What flowers?', reply }).job
    const key = ask()
    cmd(owner, space, 'allowance', { limit: 0 })
    await execute(key, 1)
    expect(calls).toBe(0)
    expect(info(viewer).viewerReads.remaining).toBe(1)
    cmd(owner, space, 'allowance', { limit: 50000 })
    cmd(viewer, viewer, 'retry', { id: key })
    await execute(key, 2)
    await execute(key, 2)
    expect(calls).toBe(1)
    expect(info(viewer).viewerReads.remaining).toBe(0)
    expect(info(other).viewerReads.remaining).toBe(1)
    expect(viewerReads(viewer, space, Date.now() + 86400000).remaining).toBe(1)
    cmd(owner, space, 'viewerLimit', { limit: 0 })
    const paused = cmd(other, other, 'ask', { reader: space, text: 'Name the flower' }).job
    await execute(paused, 1)
    expect(one('SELECT detail FROM jobs WHERE id=?', paused).detail).toContain('Owner paused')
    cmd(owner, space, 'viewerLimit', { limit: 1 })
    const follow = ask(key)
    await execute(follow, 1)
    expect(one('SELECT state FROM jobs WHERE id=?', follow).state).toBe('blocked')
    expect(calls).toBe(1)
    expect(one('SELECT payer FROM calls WHERE job=?', key).payer).toBe(space)
    expect(search(viewer, space, 'Hyacinth').length).toBeGreaterThan(0)
    const epoch = access(viewer, space).epoch
    cmd(viewer, space, 'leave', { epoch })
    expect(() => search(viewer, space, 'Hyacinth')).toThrow()
    run("INSERT INTO members VALUES(?,?,'editor')", space, viewer)
    expect(() => cmd(viewer, space, 'save', { epoch, base: 1, id: doc, body: 'stale' })).toThrow()
    expect(() => cmd(viewer, space, 'save', { base: 1, id: doc, body: 'stale' })).toThrow()
    cmd(owner, space, 'role', { role: 'viewer', person: viewer })
    expect(info(viewer).viewerReads.remaining).toBe(0)
    expect(() => cmd(viewer, viewer, 'retry', { id: follow })).toThrow()
    expect(() => ask()).toThrow()
    expect(() =>
      cmd(viewer, viewer, 'ask', { reader: space, readerEpoch: epoch, text: 'Old request' }),
    ).toThrow()
    expect(
      cmd(viewer, viewer, 'ask', {
        reader: space,
        readerEpoch: access(viewer, space).epoch,
        text: 'New request',
      }).job,
    ).toBeTruthy()
  } finally {
    globalThis.fetch = previous
  }
})
