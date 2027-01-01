import { test, expect } from 'bun:test'
import './home'
process.env.JM_PUSH_CONTACT = 'mailto:trial@example.invalid'
import { generateVAPIDKeys } from 'web-push'
import { randomBytes } from 'node:crypto'
const { id, run, one } = await import('../../src/server/store')
await import('../../src/server/auth')
const { command } = await import('../../src/server/api')
const { subscribe, unsubscribe, attention, dispatch } = await import('../../src/server/notifications')
function fixture() {
  const actor = id(),
    session = id(),
    device = id()
  const me = { id: actor, session }
  run('INSERT INTO people VALUES(?,?,1,NULL)', actor, 'Private member')
  run('INSERT INTO sessions VALUES(?,?,?,?)', session, actor, id(), Date.now() + 172800000)
  run('INSERT INTO clients VALUES(?,?,?,?)', session, device, 'Browser', Date.now())
  const send = (action: string, data: any, scope = actor) =>
    command(actor, { key: id(), scope, action, ...data }) as any
  const source = send('create', { name: 'Brief' }).id
  const target = send('create', { name: 'Plan' }).id
  send('model', { model: 'local' }, source)
  send('save', { title: 'Notes', body: 'Private marker', base: 0 }, source)
  const job = send('ask', { text: 'Review Brief and copy the findings to Plan' }).job
  const now = Date.now()
  run("UPDATE jobs SET state='waiting',updated=?,findings='[]' WHERE id=?", now, job)
  const sub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/' + id(),
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
  }
  return { now, job, source, target, me, device, sub, send }
}
test('device opt in only, two generic alerts with reauthorization, no duplication', async () => {
  const { now, job, me, device, sub, send } = fixture()
  const seen: string[] = []
  const transport = async (_: unknown, token: string) => {
    seen.push(token)
    return 201
  }
  await dispatch(transport, now)
  expect(seen).toHaveLength(0)
  expect(attention(me).actions).toEqual([{ action: 'review', expires: now + 86400000 }])
  expect(() => subscribe(me, id(), sub)).toThrow()
  expect(() => subscribe(me, device, { ...sub, endpoint: 'http://localhost:4381/' })).toThrow()
  subscribe(me, device, sub)
  expect(attention(me).enabled).toBe(true)
  await Promise.all([dispatch(transport, now), dispatch(transport, now)])
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatch(/^[a-f0-9-]{36}$/)
  expect(attention(me, seen[0]).eligible).toBe(true)
  expect(attention({ ...me, session: id() }, seen[0]).eligible).toBe(false)
  expect(JSON.stringify(attention(me))).not.toContain(job)
  await dispatch(transport, now + 23 * 3600000 - 1)
  expect(seen).toHaveLength(1)
  await dispatch(transport, now + 23 * 3600000)
  await dispatch(transport, now + 23 * 3600000 + 1)
  expect(seen).toHaveLength(2)
  send('decline', { id: job, generation: 1 })
  expect(attention(me, seen[0]).eligible).toBe(false)
  expect(attention(me).actions).toEqual([])
  unsubscribe(me, device)
  expect(attention(me).enabled).toBe(false)
})
test('device loss and revoked Space access invalidate pending alerts', async () => {
  for (const reason of ['loss', 'role', 'off', 'expires', 'gone']) {
    const { me, device, sub, source, now } = fixture()
    subscribe(me, device, sub)
    let token = ''
    await dispatch(async (_, t) => {
      token = t
      return reason === 'gone' ? 410 : 201
    }, now)
    expect(token).toBeTruthy()
    if (reason === 'loss') run('DELETE FROM sessions WHERE id=?', me.session)
    if (reason === 'role') run('DELETE FROM members WHERE space=? AND person=?', source, me.id)
    if (reason === 'off') unsubscribe(me, device)
    if (reason === 'expires') run('UPDATE sessions SET expires=0 WHERE id=?', me.session)
    expect(attention(me, token).eligible).toBe(false)
    let count = 0
    await dispatch(
      async () => {
        count++
        return 201
      },
      now + 23 * 3600000,
    )
    expect(count).toBe(0)
    if (reason !== 'role') expect(attention(me).enabled).toBe(false)
    if (attention(me).enabled) unsubscribe(me, device)
  }
})

test('a late relay response cannot reactivate a receipt after opting out and back in', async () => {
  const { me, device, sub, now } = fixture()
  subscribe(me, device, sub)
  let receipt = ''
  await dispatch(async (_, token) => {
    receipt = token
    unsubscribe(me, device)
    subscribe(me, device, sub)
    return 201
  }, now)
  expect(receipt).toBeTruthy()
  expect(attention(me, receipt).eligible).toBe(false)
  unsubscribe(me, device)
})

test('relay outages do not replay an uncertain send or change the decision', async () => {
  const { me, device, sub, job, now } = fixture()
  subscribe(me, device, sub)
  let count = 0
  const fail = async () => {
    count++
    throw Error('Unknown delivery')
  }
  await dispatch(fail, now)
  await dispatch(fail, now + 60000)
  expect(count).toBe(1)
  expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('waiting')
  unsubscribe(me, device)
})
