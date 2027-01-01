import { test, expect } from 'bun:test'
import './home'
const { id, run, append, one } = await import('../../src/server/store')
const { stateFor, events } = await import('../../src/server/live')
const { presence } = await import('../../src/server/presence')
const { command } = await import('../../src/server/api')
function login(actor = id()) {
  const session = id()
  run('INSERT OR IGNORE INTO people VALUES(?,?,1,NULL)', actor, 'Person')
  run('INSERT INTO sessions VALUES(?,?,?,?)', session, actor, id(), Date.now() + 60000)
  run('INSERT INTO clients VALUES(?,?,?,?)', session, id(), 'test', Date.now())
  return { id: actor, active: 1, session, name: 'Person' }
}
function setup() {
  const a = login(),
    b = login()
  const space = (command(a.id, { scope: a.id, action: 'create', name: 'Shared', key: id() }) as any).id
  run("INSERT INTO members VALUES(?,?,'editor')", space, b.id)
  return { a, b, space }
}
test('cursor cannot cross devices, actors or grant changes', () => {
  const { a, b, space } = setup()
  const another = login(b.id)
  const before = stateFor(b)
  expect(stateFor(another, before.cursor).partial).toBe(false)
  expect(stateFor(a, before.cursor).partial).toBe(false)
  expect(stateFor(b, 'unknown').partial).toBe(false)
  append(a.id, a.id, 'PRIVATE MARKER')
  const privateUpdate = stateFor(b, before.cursor)
  expect(privateUpdate.partial).toBe(true)
  expect(privateUpdate.sections?.map((s) => s.id)).toEqual([b.id])
  expect(JSON.stringify(privateUpdate)).not.toContain('PRIVATE MARKER')
  append(a.id, space, 'permitted')
  const changed = stateFor(b, privateUpdate.cursor)
  expect(changed.sections?.find((s) => s.id === space).messages[0].text).toBe('permitted')
  run('DELETE FROM members WHERE person=? AND space=?', b.id, space)
  const after = stateFor(b, changed.cursor)
  expect(after.partial).toBe(false)
  expect(JSON.stringify(after)).not.toContain('permitted')
})
test('resume filters private changes, resets on revoked access and terminates on logout', async () => {
  const { a, b, space } = setup()
  const { cursor } = stateFor(b)
  append(a.id, a.id, 'PRIVATE MARKER')
  const req = new Request('http://localhost/events', { headers: { 'Last-Event-ID': cursor } })
  const stream = events(req, b).body!.getReader()
  const frame = async () => new TextDecoder().decode((await stream.read()).value)
  try {
    expect(await frame()).toMatch(/^id: [a-f0-9-]{36}\ndata: alive\n\n$/)
    append(a.id, a.id, 'PRIVATE MARKER')
    await Bun.sleep(145)
    append(a.id, space, 'SHARED MARKER')
    expect(await frame()).toMatch(/^id: [a-f0-9-]{36}\ndata: changed\n\n$/)
    run('DELETE FROM members WHERE person=? AND space=?', b.id, space)
    append(a.id, space, 'AFTER REMOVAL')
    expect(await frame()).toMatch(/^id: [a-f0-9-]{36}\ndata: reset\n\n$/)
    run('DELETE FROM sessions WHERE id=?', b.session)
    expect(await frame()).toBe('data: revoked\n\n')
    expect((await stream.read()).done).toBe(true)
  } finally {
    await stream.cancel()
  }
})
test('an expired second-device cursor resets to one authorized full snapshot', async () => {
  const { a, b, space } = setup()
  const second = login(b.id)
  const originalNow = Date.now
  const baseline = Math.floor(originalNow() / 86400000) * 86400000 + 12 * 3600000
  run('UPDATE sessions SET expires=? WHERE id=?', baseline + 3600000, second.session)
  Date.now = () => baseline
  let stream: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const { cursor } = stateFor(second)
    append(a.id, a.id, 'PRIVATE F12 MARKER')
    append(a.id, space, 'SHARED F12 MARKER')
    Date.now = () => baseline + 300001
    const req = new Request('http://localhost/events', { headers: { 'Last-Event-ID': cursor } })
    stream = events(req, second).body!.getReader()
    const frame = new TextDecoder().decode((await stream.read()).value)
    expect(frame).toMatch(/^id: [a-f0-9-]{36}\ndata: reset\n\n$/)
    const recovered = stateFor(second, cursor)
    expect(recovered.partial).toBe(false)
    const messages = recovered.sections.find((s: any) => s.id === space).messages
    expect(messages.filter((m: any) => m.text === 'SHARED F12 MARKER')).toHaveLength(1)
    expect(JSON.stringify(recovered)).not.toContain('PRIVATE F12 MARKER')
    const incremental = stateFor(second, recovered.cursor)
    expect(incremental.partial).toBe(true)
    expect(incremental.sections.map((s: any) => s.id)).toEqual([b.id])
    expect(JSON.stringify(incremental)).not.toContain('SHARED F12 MARKER')
  } finally {
    await stream?.cancel()
    Date.now = originalNow
  }
})
test('transient presence invalidates only its Space and does not become a durable event', () => {
  const { a, b, space } = setup()
  const doc = (
    command(a.id, { scope: space, key: id(), action: 'save', title: 'Test', base: 0, body: 'Notes' }) as any
  ).id
  const before = stateFor(a)
  const high = () => one('SELECT max(id) n FROM events').n
  const n = high()
  const data = { doc, epoch: 1, tab: id(), sequence: 1, editing: true }
  presence(b, space, data)
  const during = stateFor(a, before.cursor)
  expect(during.sections?.find((s) => s.id === space).docs[0].editors).toEqual(['Person'])
  presence(b, space, { ...data, sequence: 2, editing: false })
  expect(stateFor(a, during.cursor).sections?.find((s) => s.id === space).docs[0].editors).toEqual([])
  expect(high()).toBe(n)
})
