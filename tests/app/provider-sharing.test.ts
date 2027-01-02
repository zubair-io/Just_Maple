import { expect, test } from 'bun:test'
import './home'

const { id, one, run } = await import('../../src/server/store')
const { command, invalidate, snapshot } = await import('../../src/server/api')
const { connect, disconnect, ownedConnections, share, unshare, transport } = await import('../../src/server/providers')
const { execute } = await import('../../src/server/inference')

test('one personal credential can be shared with two Spaces and revoked independently', async () => {
  const owner = id(), editor = id(), key = 'shared-' + id()
  for (const person of [owner, editor]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const a = command(owner, { key: id(), scope: owner, action: 'create', name: 'One' }).id
  const b = command(owner, { key: id(), scope: owner, action: 'create', name: 'Two' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", a, editor)
  run("INSERT INTO members VALUES(?,?,'editor')", b, editor)
  const old = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ data: [{ id: 'shared-model' }] })) as typeof fetch
  try {
    await connect(editor, editor, { key: id(), endpoint: 'https://shared.example/v1', credential: key }, () => invalidate(editor))
    expect(transport(a).authorization).toBeUndefined()
    share(editor, a, { key: id(), connection: editor }, () => invalidate(a))
    share(editor, b, { key: id(), connection: editor }, () => invalidate(b))
    expect(transport(a).authorization).toBe('Bearer ' + key)
    expect(transport(b).authorization).toBe('Bearer ' + key)
    expect(snapshot({ id: owner, active: 1 }).sections.find((s: any) => s.id === a).connection.owner).toBe(editor)
    expect(JSON.stringify(snapshot({ id: owner, active: 1 }))).not.toContain(key)
    unshare(editor, a, { key: id() }, () => invalidate(a))
    expect(transport(a).authorization).toBeUndefined()
    expect(transport(b).authorization).toBe('Bearer ' + key)
    run('DELETE FROM members WHERE space=? AND person=?', b, editor)
    expect(transport(b).authorization).toBeUndefined()
    run("INSERT INTO members VALUES(?,?,'editor')", b, editor)
    expect(transport(b).authorization).toBeUndefined()
  } finally {
    globalThis.fetch = old
  }
})

test('a member cannot share another person’s credential or share outside membership', async () => {
  const owner = id(), other = id()
  for (const person of [owner, other]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const space = command(owner, { key: id(), scope: owner, action: 'create', name: 'Shared' }).id
  const old = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ data: [{ id: 'private-model' }] })) as typeof fetch
  try {
    await connect(owner, owner, { key: id(), endpoint: 'https://private.example/v1', credential: 'secret-' + id() }, () => invalidate(owner))
    expect(() => share(other, space, { key: id(), connection: owner }, () => invalidate(space))).toThrow()
    run("INSERT INTO members VALUES(?,?,'viewer')", space, other)
    expect(() => share(other, space, { key: id(), connection: owner }, () => invalidate(space))).toThrow()
    expect(one('SELECT * FROM provider_shares WHERE space=?', space)).toBeNull()
  } finally {
    globalThis.fetch = old
  }
})

test('one person can own several providers and revoke one without affecting another', async () => {
  const person = id(), second = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const space = command(person, { key: id(), scope: person, action: 'create', name: 'Multiple' }).id
  const old = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ data: [{ id: 'test-model' }] })) as typeof fetch
  try {
    await connect(person, person, { key: id(), endpoint: 'https://first.example/v1', credential: 'first-key' }, invalidate)
    await connect(person, person, { key: id(), connection: second,
      endpoint: 'https://second.example/v1', credential: 'second-key' }, invalidate)
    expect(ownedConnections(person)).toHaveLength(2)
    share(person, space, { key: id(), connection: second }, invalidate)
    expect(transport(space).authorization).toBe('Bearer second-key')
    disconnect(person, person, { key: id(), connection: second }, invalidate)
    expect(transport(space).authorization).toBeUndefined()
    expect(transport(person).authorization).toBe('Bearer first-key')
  } finally {
    globalThis.fetch = old
  }
})

test('the member paying for a shared provider controls its model and limit', async () => {
  const owner = id(), payer = id()
  for (const person of [owner, payer]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const space = command(owner, { key: id(), scope: owner, action: 'create', name: 'Budget' }).id
  run("INSERT INTO members VALUES(?,?,'viewer')", space, payer)
  const old = globalThis.fetch
  globalThis.fetch = (async (url: any) => String(url).endsWith('/models')
    ? Response.json({ data: [{ id: 'paid-model' }] })
    : Response.json({ choices: [{ message: { content: 'Hello.' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } })) as typeof fetch
  try {
    await connect(payer, payer, { key: id(), endpoint: 'https://paid.example/v1', credential: 'pay-' + id() }, invalidate)
    share(payer, space, { key: id(), connection: payer }, invalidate)
    expect(() => command(owner, { key: id(), scope: space, action: 'allowance', limit: 1000 })).toThrow('connection owner')
    expect(() => command(owner, { key: id(), scope: space, action: 'model', model: 'paid-model' })).toThrow('connection owner')
    command(payer, { key: id(), scope: space, action: 'allowance', limit: 10000 })
    command(payer, { key: id(), scope: space, action: 'model', model: 'paid-model' })
    expect(one('SELECT model FROM spaces WHERE id=?', space).model).toBe('paid-model')
    await connect(payer, payer, { key: id(), endpoint: 'https://new.example/v1', credential: 'new-' + id() }, invalidate)
    expect(one('SELECT model FROM spaces WHERE id=?', space).model).toBeNull()
    expect(transport(space).endpoint).toBe('https://new.example/v1')
    command(payer, { key: id(), scope: space, action: 'model', model: 'paid-model' })
    const job = command(owner, { key: id(), scope: space, action: 'ask', text: 'Say hello.' }).job
    await execute(job, 1)
    expect(one('SELECT credential_owner FROM calls WHERE job=?', job).credential_owner).toBe(payer)
    expect(snapshot({ id: payer, active: 1 }).person.providerUsage.actual).toBe(12)
    run('DELETE FROM members WHERE space=? AND person=?', space, payer)
    expect(one('SELECT model FROM spaces WHERE id=?', space).model).toBeNull()
    expect(one('SELECT * FROM allowances WHERE scope=?', space)).toBeNull()
  } finally {
    globalThis.fetch = old
  }
})
