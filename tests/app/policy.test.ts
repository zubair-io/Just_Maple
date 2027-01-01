import { test, expect } from 'bun:test'
import './home'
const { run, one, id, access, documentHeads } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { explainTransfer } = await import('../../src/server/transfer-proof')
const { revision } = await import('../../src/server/revisions')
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
  expect(one("SELECT state FROM review_decisions WHERE job=? AND generation=1", job).state).toBe("consumed")
  expect(() => call(a, a, 'share', { id: job, generation: 1, anchors: [2] })).toThrow()
  expect(JSON.stringify(snapshot({ id: b, active: 1 }))).not.toMatch(/Private marker|Hidden test/)
  const conflict = snapshot({ id: b, active: 1 }).sections.find((s: any) => s.id === dest).conflicts[0]
  expect(conflict.id === job).toBeFalse()
  expect(JSON.stringify(conflict)).not.toContain(src)
  expect(() => call(b, dest, 'resolve', { id: job, base: 1 })).toThrow()
  expect(() => call(b, b, 'resolve', { id: conflict.id, base: 1 })).toThrow()
  const receipt = call(b, dest, 'resolve', { id: conflict.id, base: 1 })
  expect(receipt.requester).toBeUndefined()
  const why = revision(b, doc).why
  expect(why).toEqual({ verified: true, requester: a, savedBy: b, version: 2, count: 1, base: 1 })
  const sharedMessage = one('SELECT message FROM transfer_messages WHERE doc=?', doc).message
  expect(explainTransfer(b, 'messages', sharedMessage)).toEqual(why)
  expect(explainTransfer(a, 'messages', sharedMessage)).toEqual(why)
  expect(explainTransfer(a, 'work', job)).toEqual({ ...why, source: 'Maple', target: 'Notebooks' })
  expect(() => explainTransfer(b, 'work', job)).toThrow()
  expect(() => explainTransfer(id(), 'messages', sharedMessage)).toThrow()
  expect(revision(b, doc, 1).why).toBeNull()
  expect(JSON.stringify(why)).not.toContain(job)
  expect(JSON.stringify(why)).not.toContain(src)
  expect(() => revision(id(), doc)).toThrow()
  expect(receipt.version).toBe(2)
  expect(documentHeads(dest)[0].body).toBe('Alex edit\n\n- [ ] Approved test')
  expect(() => call(b, dest, 'resolve', { id: conflict.id, base: 1 })).toThrow()
  run("UPDATE revisions SET body='Changed' WHERE doc=? AND version=2", doc)
  expect(revision(b, doc, 2).why).toEqual({ verified: false })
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
async function capture(job: string, generation = 1) {
  const old = globalThis.fetch
  let request: any
  try {
    globalThis.fetch = (async (_: unknown, init: any) => {
      request = JSON.parse(init.body)
      return Response.json({ choices: [{ message: { content: 'Derived answer' } }] })
    }) as any
    await execute(job, generation)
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
  const earlier = append(person, person, 'The canopy opens in June')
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
  expect(packet.retrieved[0].recorded).toBeGreaterThan(0)
  expect(packet.history).toHaveLength(8)
  expect(packet.history[0].text).toBe('Unrelated 9992')
  expect(JSON.stringify(packet)).not.toContain(earlier)
  expect(JSON.stringify(packet)).not.toContain(n.id)
  expect(packet.history[0]).not.toHaveProperty('id')
  expect(one('SELECT ref FROM evidence WHERE job=? AND ref=?', first.job, earlier).ref).toBe(earlier)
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

test('stop holds a running slot, delayed receipts stay with the payer, and caps reject before dispatch', async () => {
  const { next } = await import('../../src/server/inference')
  const { balance } = await import('../../src/server/scheduler')
  const space = call(a, a, 'create', { name: 'Lab' }).id
  call(a, space, 'model', { model: 'test' })
  run("INSERT INTO members VALUES(?,?,'editor')", space, b)
  expect(() => call(b, space, 'allowance', { limit: 100 })).toThrow()
  call(a, space, 'allowance', { limit: 100 })
  const ask = () => call(b, b, 'ask', { reader: space, text: 'Hello' }).job
  const old = globalThis.fetch
  let calls = 0,
    finish: any
  try {
    globalThis.fetch = (() => {
      calls++
      return new Promise((resolve) => {
        finish = resolve
      })
    }) as any
    const first = ask()
    await execute(first, 1)
    expect(calls).toBe(0)
    expect(one('SELECT detail FROM jobs WHERE id=?', first).detail).toContain('allowance')
    call(a, space, 'allowance', { limit: 50000 })
    const second = ask()
    const pending = execute(second, 1)
    expect(balance(space).reserved).toBeGreaterThan(4096)
    call(b, b, 'stop', { id: second, generation: 1 })
    expect(next()).toBeNull()
    finish(
      Response.json({
        usage: { prompt_tokens: 50, completion_tokens: 11 },
        choices: [{ message: { content: 'too late' } }],
      }),
    )
    await pending
    expect(one('SELECT state FROM jobs WHERE id=?', second).state).toBe('cancelled')
    expect(balance(space).actual).toBe(61)
    expect(balance(space).reserved).toBe(0)
    expect(calls).toBe(1)
  } finally {
    globalThis.fetch = old
  }
})

test('a killed API cannot replay a dispatch or release a reservation on restart', async () => {
  const { recover, slot, clearIdle, pick, balance } = await import('../../src/server/scheduler')
  const actor = id()
  run('INSERT INTO people VALUES(?,?,1,?)', actor, 'Crash', 'local')
  const j = call(actor, actor, 'ask', { text: 'Check this' }).job
  const other = call(a, a, 'ask', { text: 'Other account' }).job
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      `
 import {execute} from './src/server/inference'
 globalThis.fetch=async()=>{process.kill(process.pid,'SIGKILL')}
 await execute('${j}',1)
 `,
    ],
    { env: { ...process.env, JM_DATA: process.env.JM_DATA } },
  )
  await child.exited
  expect(child.signalCode).toBe('SIGKILL')
  expect(slot().job).toBe(j)
  const attempt = slot().attempt
  recover()
  expect(slot().slot).toBe('unknown')
  expect(pick()).toBeNull()
  expect(one('SELECT state FROM jobs WHERE id=?', other).state).toBe('queued')
  await execute(j, 1)
  expect(one('SELECT state FROM jobs WHERE id=?', j).state).toBe('blocked')
  const held = balance(actor).reserved
  expect(held).toBeGreaterThan(4096)
  expect(() => clearIdle(id())).toThrow()
  clearIdle(attempt)
  expect(() => clearIdle(attempt)).toThrow()
  expect(balance(actor).reserved).toBe(held)
  run('UPDATE calls SET finished=? WHERE attempt=?', Date.now() - 901000, attempt)
  expect(balance(actor).estimated).toBe(held)
  expect(balance(actor).actual).toBe(0)
  expect(pick()).toBeTruthy()
})
test('rotate people and Spaces and grant the oldest review after four answers', async () => {
  const { pick, reserve, finish } = await import('../../src/server/scheduler')
  const { db } = await import('../../src/server/store')
  db.exec('SAVEPOINT fair')
  try {
    run("UPDATE jobs SET state='cancelled' WHERE state='queued'")
    run('DELETE FROM calls')
    const space = call(a, a, 'create', { name: 'Workroom' }).id
    call(a, space, 'model', { model: 'test' })
    call(a, space, 'save', { title: 'Page', body: 'test', base: 0 })
    const review = call(a, space, 'ask', { text: 'Review documents' }).job
    const enqueue = (person: string, scope: string) => call(person, scope, 'ask', { text: 'Explain' }).job
    const first = enqueue(a, a)
    const second = enqueue(b, b)
    const third = enqueue(a, space)
    const fourth = enqueue(b, b)
    enqueue(a, a)
    for (const expected of [first, second, third, fourth]) {
      expect(pick().id).toBe(expected)
      const attempt = id()
      run("UPDATE jobs SET state='running',attempt=? WHERE id=?", attempt, expected)
      reserve(one('SELECT * FROM jobs WHERE id=?', expected), attempt, 'sample')
      finish(attempt, true, { prompt_tokens: 1, completion_tokens: 2 })
      run("UPDATE jobs SET state='ready' WHERE id=?", expected)
    }
    expect(pick().id).toBe(review)
  } finally {
    db.exec('ROLLBACK TO fair; RELEASE fair')
  }
})
test('a closed workflow only blocks its own undelivered generation', async () => {
  const { blockClosed } = await import('../../src/server/scheduler')
  const job = call(a, a, 'ask', { text: 'Lost dispatch' }).job
  const state = () => one('SELECT state FROM jobs WHERE id=?', job).state
  blockClosed(job, 1)
  expect(state()).toBe('blocked')
  call(a, a, 'retry', { id: job })
  blockClosed(job, 1)
  expect(state()).toBe('queued')
  await capture(job, 2)
  blockClosed(job, 2)
  expect(state()).toBe('ready')
})

test('native callback binds home, S256, state, fresh nonce and device, once only', async () => {
  const { createHash, generateKeyPairSync, sign } = await import('node:crypto')
  const { origin } = await import('../../src/server/store')
  const { binding, issue, exchange } = await import('../../src/server/handoff')
  const pair = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const device = pair()
  const verifier = 'z'.repeat(43)
  const params = {
    state: 's'.repeat(43),
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    method: 'S256',
    home: origin,
    callback: 'app.justmaple.blackmaple:/session',
    key: device.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  }
  for (const bad of [
    { method: 'plain' },
    { callback: 'https://example.org' },
    { callback: 'app.justmaple.blackmaple.preview:/session/other' },
    { callback: 'app.justmaple.blackmaple.preview:/session?next=bad' },
    { home: 'https://example.org' },
    { key: 'x' },
  ])
    expect(() => binding({ ...params, ...bad })).toThrow()
  const credential = id()
  run('INSERT INTO credentials VALUES(?,?,?,0)', credential, a, new Uint8Array(1))
  const data = binding(params)
  const { code, state } = issue(data, a, credential)
  const proof = { code, state, verifier }
  const { nonce } = exchange('nonce', { code, state })
  const signed = (key: ReturnType<typeof pair>, text = nonce) =>
    sign('sha256', Buffer.from(text), key.privateKey).toString('base64url')
  const signature = signed(device)
  for (const bad of [
    { signature: signed(pair()) },
    { signature: signed(device, 'old') },
    { verifier: 'y'.repeat(43) },
    { state: 'other' },
  ])
    expect(() => exchange('redeem', { ...proof, signature, ...bad })).toThrow()
  const { auth, who } = await import('../../src/server/auth')
  const response = await auth('redeem', { ...proof, signature }, null)
  const cookie = response.headers.get('Set-Cookie')!
  expect(cookie).toContain('Max-Age=604800')
  const req = new Request(origin, { headers: { cookie: cookie.split(';')[0] } })
  const me = who(req)
  expect(me.id).toBe(a)
  const { expires } = one('SELECT expires FROM sessions WHERE id=?', me.session)
  const now = Date.now
  try {
    Date.now = () => expires - 1
    expect(who(req).id).toBe(a)
    Date.now = () => expires
    expect(who(req)).toBeNull()
  } finally {
    Date.now = now
  }
  expect(expires - now()).toBeGreaterThan(604799000)
  await auth('signout', {}, me)
  expect(who(req)).toBeNull()
  expect(() => exchange('redeem', { ...proof, signature })).toThrow()
  const late = issue(data, a, credential)
  const clock = Date.now
  try {
    Date.now = () => clock() + 61000
    expect(() => exchange('nonce', late)).toThrow()
  } finally {
    Date.now = clock
  }
})

test('session handles cannot start revocation across identities or replace a login cookie', async () => {
  const { auth, devices, who } = await import('../../src/server/auth')
  const session = id(),
    handle = id()
  run('INSERT INTO sessions VALUES(?,?,?,?)', session, a, id(), Date.now() + 30000)
  run('INSERT INTO clients VALUES(?,?,?,?)', session, handle, 'Apple app', Date.now())
  const owner = { id: a, session, active: true }
  const other = { id: b, session: id(), active: true }
  expect(devices(other)).toEqual([])
  expect(devices(owner)[0].handle).toBe(handle)
  expect(who(new Request('https://localhost', { headers: { cookie: 'jm=' + handle } }))).toBeNull()
  const action = { kind: 'revoke', handle }
  await expect(auth('begin', action, other)).rejects.toThrow()
  await expect(auth('begin', action, owner)).rejects.toThrow()
  expect(one('SELECT person FROM sessions WHERE id=?', session).person).toBe(a)
})

test('only the current signed-in credential can authorize another passkey or remove a spare', async () => {
  const { auth } = await import('../../src/server/auth')
  const { passkeys } = await import('../../src/server/passkeys')
  const holder = id(),
    session = id(),
    primary = id(),
    backup = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', holder, 'Owner')
  run('INSERT INTO credentials VALUES(?,?,?,0)', primary, holder, new Uint8Array(1))
  run('INSERT INTO sessions VALUES(?,?,?,?)', session, holder, primary, Date.now() + 30000)
  const me = { id: holder, active: true, session }
  const key = passkeys(me)[0]
  expect(key.current).toBe(1)
  await expect(auth('begin', { kind: 'removeKey', handle: key.handle }, me)).rejects.toThrow()
  await expect(auth('begin', { kind: 'attach' }, me)).rejects.toThrow()
  await expect(auth('begin', { kind: 'addKey', name: 'Recovery' }, null)).rejects.toThrow()
  run('INSERT INTO credentials VALUES(?,?,?,0)', backup, holder, new Uint8Array(1))
  const spare = passkeys(me).find((x) => !x.current)
  const request = await auth('begin', { kind: 'removeKey', handle: spare.handle }, me)
  expect((await request.json()).options.allowCredentials.map((x: any) => x.id)).toEqual([primary])
  await expect(
    auth('begin', { kind: 'removeKey', handle: spare.handle }, { id: b, active: true, session: id() }),
  ).rejects.toThrow()
})

test('removing a passkey also invalidates an outstanding native code and its live sessions', async () => {
  const { createHash, generateKeyPairSync, sign } = await import('node:crypto')
  const { origin } = await import('../../src/server/store')
  const { binding, issue, exchange } = await import('../../src/server/handoff')
  const { removeKey, passkeys } = await import('../../src/server/passkeys')
  const person = id(),
    session = id(),
    lostSession = id(),
    first = id(),
    lost = id()
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Operator')
  for (const [credential, s] of [
    [first, session],
    [lost, lostSession],
  ]) {
    run('INSERT INTO credentials VALUES(?,?,?,0)', credential, person, new Uint8Array(1))
    run('INSERT INTO sessions VALUES(?,?,?,?)', s, person, credential, Date.now() + 30000)
  }
  const verifier = 'x'.repeat(43)
  const pending = issue(
    binding({
      state: 'r'.repeat(43),
      challenge: createHash('sha256').update(verifier).digest('base64url'),
      method: 'S256',
      home: origin,
      callback: 'app.justmaple.blackmaple:/session',
      key: key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    }),
    person,
    lost,
  )
  const { nonce } = exchange('nonce', pending)
  const signature = sign('sha256', Buffer.from(nonce), key.privateKey).toString('base64url')
  const actor = { id: person, session }
  removeKey(actor, passkeys(actor).find((k) => !k.current).handle, first)
  expect(() => exchange('redeem', { ...pending, signature, verifier })).toThrow()
  expect(one('SELECT 1 FROM sessions WHERE id=?', lostSession)).toBeNull()
  expect(passkeys(actor)).toHaveLength(1)
  expect(() => removeKey(actor, passkeys(actor)[0].handle, first)).toThrow()
})
test('a viewer without a model privately expands one exact change against the Space allowance', async () => {
  const space = call(a, a, 'create', { name: 'Teams' }).id
  const viewer = id()
  run("INSERT INTO people VALUES(?, 'Guest',1,NULL)", viewer)
  run("INSERT INTO members VALUES(?,?,'viewer')", space, viewer)
  call(a, space, 'model', { model: 'team-local' })
  call(viewer, viewer, 'ask', { text: 'Remember my PRIVATE-MARKER' })
  const doc = call(a, space, 'save', { title: 'Plan', base: 0, body: 'Original line' })
  call(a, space, 'save', { ...doc, title: 'Plan', base: 1, body: 'Original line\nBuild Wednesday' })
  call(a, space, 'save', { title: 'Other', base: 0, body: 'UNRELATED-MARKER' })
  const ask = (text: string, reply?: string) => call(viewer, viewer, 'ask', { text, reader: space, reply })
  const list = ask('What changed?').job
  const read = () => snapshot({ id: viewer, active: 1 }).sections[0].jobs.find((j: any) => j.id === list)
  expect(read().state).toBe('ready')
  expect(read().changes[1]).toMatchObject({ revision: 2, title: 'Plan', anchor: 2 })
  expect(one('SELECT 1 FROM calls WHERE job=?', list)).toBeNull()
  call(a, space, 'save', { ...doc, title: 'Plan', base: 2, body: 'NEWER-MARKER' })
  expect(() => ask('Expand the 9th result', list)).toThrow()
  const follow = ask('Expand the second one', list).job
  const packet = await capture(follow)
  expect(packet.referencedResult).toHaveLength(1)
  expect(packet.referencedResult[0]).toMatchObject({ revision: 2, anchor: 2, outdated: true })
  expect(JSON.stringify(packet)).toContain('Build Wednesday')
  expect(JSON.stringify(packet)).not.toMatch(/PRIVATE-MARKER|UNRELATED-MARKER|NEWER-MARKER/)
  expect(one('SELECT actor,payer,model FROM calls WHERE job=?', follow)).toEqual({
    actor: viewer,
    payer: space,
    model: 'team-local',
  })
  expect(JSON.stringify(snapshot({ id: a, active: 1 }))).not.toContain('Expand the second one')
  run('DELETE FROM members WHERE space=? AND person=?', space, viewer)
  expect(read()).toBeUndefined()
  expect(() => ask('Expand the second one', list)).toThrow()
})

test('a model-free change list preserves Unicode, caps text and leaves unrelated requests alone', () => {
  const owner = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', owner, 'Reader')
  const space = call(owner, owner, 'create', { name: 'Studio' }).id
  const ask = (text: string) => call(owner, owner, 'ask', { text, reader: space })
  const empty = ask('What changed?')
  expect(one('SELECT answer FROM messages WHERE id=?', empty.message).answer).toContain(
    'No document revisions',
  )
  const doc = call(owner, space, 'save', { title: 'Design', base: 0, body: '👋🏽 Maple 🌳' })
  call(owner, space, 'save', { ...doc, title: 'Design', base: 1, body: '👋🏽 Maple 🌱' })
  call(owner, space, 'save', { ...doc, title: 'Design', base: 2, body: '👋🏽 Maple 🌱' + '🍁'.repeat(500) })
  const list = ask('Show recent changes').job
  const read = () => snapshot({ id: owner, active: 1 }).sections[0].jobs.find((j: any) => j.id === list)
  expect(read().changes[1]).toMatchObject({ removed: '🌳', added: '🌱' })
  expect(read().changes[0].added).toBe('🍁'.repeat(400) + '…')
  const other = ask('What changed? How do I publish the document?')
  expect(one('SELECT kind FROM jobs WHERE id=?', other.job).kind).not.toBe('changes')
  run('DELETE FROM revisions WHERE doc=? AND version=1', doc.id)
  expect(read().changes.map((c: any) => c.anchor)).toEqual([1])
  expect(() => call(owner, owner, 'ask', { text: 'Expand the second change', reply: list })).toThrow(
    'no longer available',
  )
})

test('a Space model switch cannot redirect a private reader or revive a disclosure', () => {
  const space = call(a, a, 'create', { name: 'Spruce' }).id
  call(a, space, 'model', { model: 'old' })
  call(a, space, 'save', { base: 0, title: 'Brief', body: 'One sentence.' })
  run("INSERT INTO members VALUES(?,?,'viewer')", space, b)
  const privateJob = call(b, b, 'ask', { text: 'Review Spruce' }).job
  const disclosure = call(a, a, 'ask', { text: 'Review Spruce and put the missing tests in Notebooks' }).job
  expect(one('SELECT target FROM jobs WHERE id=?', disclosure).target).toBe(dest)
  run("UPDATE jobs SET state='waiting' WHERE id=?", disclosure)
  call(a, space, 'model', { model: 'new' })
  for (const key of [privateJob, disclosure]) {
    expect(one('SELECT state,model FROM jobs WHERE id=?', key)).toEqual({ state: 'blocked', model: 'old' })
  }
})
