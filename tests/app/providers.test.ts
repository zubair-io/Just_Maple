import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import './home'
const { run, id, dir, one } = await import('../../src/server/store')
const { command, invalidate, snapshot } = await import('../../src/server/api')
const { connect, disconnect, models, share, transport } = await import('../../src/server/providers')

test('owned connection is sealed, scoped and idempotent across model changes', async () => {
  const owner = id(),
    editor = id(),
    secret = 'test-key-' + id()
  for (const person of [owner, editor]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const space = command(owner, { key: id(), scope: owner, action: 'create', name: 'Studio' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", space, editor)
  command(owner, { key: id(), scope: space, action: 'model', model: 'before' })
  const old = globalThis.fetch
  const calls: any[] = []
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), authorization: init.headers.Authorization })
    return Response.json({ data: [{ id: 'test-model' }] })
  }) as typeof fetch
  const args = { key: id(), endpoint: 'https://models.example/v1', credential: secret }
  try {
    await expect(connect(editor, space, args, () => invalidate(space))).rejects.toThrow()
    await expect(
      connect(owner, owner, { ...args, endpoint: 'http://192.168.1.2/v1' }, invalidate),
    ).rejects.toThrow()
    await expect(
      connect(owner, owner, { ...args, endpoint: 'https://user:pass@models.example/v1' }, () =>
        invalidate(owner),
      ),
    ).rejects.toThrow()
    const result = await connect(owner, owner, args, invalidate)
    expect(result.models).toEqual(['test-model'])
    expect(await connect(owner, owner, args, invalidate)).toEqual(result)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({ url: 'https://models.example/v1/models', authorization: 'Bearer ' + secret })
    share(owner, space, { key: id(), connection: owner }, invalidate)
    expect(one('SELECT model FROM spaces WHERE id=?', space).model).toBeNull()
    expect(transport(space).authorization).toBe('Bearer ' + secret)
    expect(transport(owner).authorization).toBe('Bearer ' + secret)
    expect(JSON.stringify(snapshot({ id: editor, active: 1 }))).not.toContain(secret)
    expect(snapshot({ id: editor, active: 1 }).sections.find((s: any) => s.id === space).provider).toBe(
      'Connected provider',
    )
    expect(JSON.stringify(snapshot({ id: owner, active: 1 }))).not.toContain(secret)
    expect(readFileSync(dir + '/app.sqlite').includes(Buffer.from(secret))).toBe(false)
    expect(await models(space, editor)).toEqual(['test-model'])
    expect(() => command(owner, { key: id(), scope: space, action: 'model', model: 'test-model' })).toThrow(
      'daily token limit',
    )
    command(owner, { key: id(), scope: space, action: 'allowance', limit: 100000 })
    command(owner, { key: id(), scope: space, action: 'model', model: 'test-model' })
    const drop = { key: id(), scope: owner }
    expect(() => disconnect(editor, space, drop, () => invalidate(space))).toThrow()
    expect(disconnect(owner, owner, drop, invalidate)).toEqual({
      endpoint: 'http://127.0.0.1:11434/v1',
    })
    expect(disconnect(owner, owner, drop, invalidate)).toEqual({
      endpoint: 'http://127.0.0.1:11434/v1',
    })
    expect(one('SELECT model FROM spaces WHERE id=?', space).model).toBeNull()
    expect(transport(space).authorization).toBeUndefined()
  } finally {
    globalThis.fetch = old
  }
})

test('personal connection remains separate from a shared Space', async () => {
  const person = id(),
    other = id()
  for (const actor of [person, other]) run('INSERT INTO people VALUES(?,?,1,NULL)', actor, actor)
  const shared = command(person, { key: id(), scope: person, action: 'create', name: 'Shared' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", shared, other)
  const old = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ data: [{ id: 'private-model' }] })) as typeof fetch
  try {
    await connect(
      person,
      person,
      { key: id(), endpoint: 'https://private.example/v1', credential: 'private-' + id() },
      () => invalidate(person),
    )
    expect(transport(person).authorization).toStartWith('Bearer private-')
    expect(transport(shared).authorization).toBeUndefined()
    expect(snapshot({ id: other, active: 1 }).sections.find((s: any) => s.id === shared).connection.configured).toBe(false)
    expect(JSON.stringify(snapshot({ id: other, active: 1 }))).not.toContain('private.example')
  } finally {
    globalThis.fetch = old
  }
})

test('a stalled model list stops testing without saving a connection', async () => {
  const person = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const old = globalThis.fetch
  globalThis.fetch = (async () => new Response(new ReadableStream({ start() {} }))) as typeof fetch
  try {
    const start = performance.now()
    await expect(
      connect(person, person, { key: id(), endpoint: 'https://stalled.example/v1', credential: 'test-key' }, () => invalidate(person)),
    ).rejects.toThrow('too long')
    expect(performance.now() - start).toBeLessThan(9500)
    expect(one('SELECT scope FROM provider_connections WHERE scope=?', person)).toBeNull()
  } finally {
    globalThis.fetch = old
  }
}, 10000)
