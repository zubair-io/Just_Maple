import { test, expect } from 'bun:test'
import './home'
const { id, run, one } = await import('../../src/server/store')
await import('../../src/server/auth')
const { command } = await import('../../src/server/api')
const { macAlerts } = await import('../../src/server/notifications')
function setup() {
  const actor = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', actor, 'Taylor')
  const now = Date.now()
  const login = (label = 'Apple app') => {
    const session = id()
    run('INSERT INTO sessions VALUES(?,?,?,?)', session, actor, id(), now + 172800000)
    run('INSERT INTO clients VALUES(?,?,?,?)', session, id(), label, now)
    return { id: actor, session }
  }
  const send = (action: string, data: any, scope = actor) =>
    command(actor, { key: id(), scope, action, ...data }) as any
  const a = send('create', { name: 'Brief' }).id
  const b = send('create', { name: 'Plan' }).id
  send('model', { model: 'local' }, a)
  send('save', { title: 'Notes', body: 'Private marker', base: 0 }, a)
  const job = send('ask', { text: 'Review Brief and copy the findings to Plan' }).job
  run("UPDATE jobs SET state='waiting',updated=?,findings='[]' WHERE id=?", now, job)
  return { me: login(), login, now, a, b, job, send }
}
test('Mac opt-in and alerts belong to one authenticated window and carry no content', () => {
  const { me, login, now, job } = setup()
  const other = login()
  const poll = (at = now) => macAlerts(me, { action: 'poll' }, at)
  expect(() => macAlerts(login('Browser'), { action: 'enable' })).toThrow()
  expect(poll().enabled).toBe(false)
  macAlerts(me, { action: 'enable' })
  const first = poll()
  expect(first.due).toHaveLength(1)
  const token = first.due[0]
  expect(token).toMatch(/^[a-f0-9-]{36}$/)
  expect(first).toEqual({ enabled: true, due: [token], active: [token] })
  expect(JSON.stringify(first)).not.toContain(job)
  expect(poll().due).toEqual([])
  expect(macAlerts(other, { action: 'check', token }).active).toEqual([])
  expect(macAlerts(me, { action: 'check', token }).active).toEqual([token])
  expect(poll(now + 23 * 3600000 - 1).due).toEqual([])
  const last = poll(now + 23 * 3600000)
  expect(last.due).toHaveLength(1)
  expect(last.active).toEqual(last.due)
  expect(poll(now + 23 * 3600000 + 1000).due).toEqual([])
  expect(poll(now + 86400000).active).toEqual([])
})
test('resolution, revocation, opt-out and sign-out invalidate return links', () => {
  for (const reason of ['resolution', 'role', 'off', 'session']) {
    const { me, job, b, send } = setup()
    macAlerts(me, { action: 'enable' })
    const [token] = macAlerts(me, { action: 'poll' }).due
    if (reason === 'resolution') send('decline', { id: job, generation: 1 })
    if (reason === 'role') run('DELETE FROM members WHERE space=? AND person=?', b, me.id)
    if (reason === 'off') macAlerts(me, { action: 'disable' })
    if (reason === 'session') {
      run('DELETE FROM sessions WHERE id=?', me.session)
      expect(() => macAlerts(me, { action: 'check', token })).toThrow()
      expect(one('SELECT count(*) n FROM mac_receipts WHERE session=?', me.session).n).toBe(0)
    } else {
      expect(macAlerts(me, { action: 'check', token }).active).toEqual([])
      expect(macAlerts(me, { action: 'poll' }).due).toEqual([])
    }
  }
})
