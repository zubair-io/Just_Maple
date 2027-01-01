import { test, expect } from 'bun:test'
import './home'
const { id, run, one, documentHeads } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { reconcile } = await import('../../src/server/inference')

function fixture() {
  const actor = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', actor, 'Taylor')
  const send = (action: string, data: any = {}, scope = actor) =>
    command(actor, { key: id(), scope, action, ...data }) as any
  const source = send('create', { name: 'Brief' }).id
  const target = send('create', { name: 'Plan' }).id
  send('model', { model: 'local' }, source)
  const doc = send('save', { title: 'Notes', base: 0, body: 'Original' }, source).id
  const job = send('ask', { text: 'Review Brief and copy the findings to Plan' }).job
  const wait = (at: number) =>
    run(
      "UPDATE jobs SET state='waiting',updated=?,findings=? WHERE id=?",
      at,
      JSON.stringify([{ anchor: 1, item: 'Test it', quote: 'Original' }]),
      job,
    )
  const jobState = () => one('SELECT * FROM jobs WHERE id=?', job)
  const decision = () => one('SELECT * FROM review_decisions WHERE job=? AND generation=1', job)
  return { actor, source, target, send, doc, job, wait, jobState, decision }
}
const day = 86400000
test('a delayed retry cannot spend a second run on an expired approval', () => {
  const { send, job, wait, jobState } = fixture()
  wait(Date.now() - day - 10)
  reconcile()
  expect(jobState().state).toBe('blocked')
  expect(() => send('retry', { id: job })).toThrow()
  expect(jobState().generation).toBe(1)
})
test('renewing replaces the source snapshot, clears selections and fences old approvals', () => {
  const { actor, send, job, source, target, doc, wait, jobState, decision } = fixture()
  const at = Date.now() - day - 1000
  wait(at)
  const request = { id: job, generation: 1 }
  expect(() => send('share', { ...request, anchors: [1] })).toThrow()
  reconcile()
  reconcile()
  expect(decision()).toMatchObject({ actor, expires: at + day, state: 'expired' })
  expect(snapshot({ id: actor, active: 1 }).sections![0].jobs[0].decision.state).toBe('expired')
  send('save', { id: doc, base: 1, body: 'Current' }, source)
  expect(() => send('renew', { id: job, generation: 2 })).toThrow()
  const op = { ...request, key: id() }
  send('renew', op)
  send('renew', op)
  expect(jobState()).toMatchObject({
    generation: 2,
    state: 'queued',
    selected: null,
    usage: null,
    findings: null,
  })
  expect(JSON.parse(jobState().inputs).docs).toEqual([{ id: doc, head: 2 }])
  wait(Date.now())
  expect(() => send('share', { ...request, anchors: [1] })).toThrow()
  expect(() => send('decline', request)).toThrow()
  expect(documentHeads(target)).toEqual([])
  send('decline', { id: job, generation: 2 })
  expect(one('SELECT state FROM review_decisions WHERE job=? AND generation=2', job).state).toBe('declined')
  expect(decision().state).toBe('expired')
})
test('changing the audience after expiry requires a new request', () => {
  const { actor, send, target, job, wait, jobState } = fixture()
  wait(Date.now() - day - 10)
  reconcile()
  const other = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', other, 'Other')
  run("INSERT INTO members VALUES(?,?,'editor')", target, other)
  send('role', { person: other, role: 'viewer' }, target)
  expect(() => send('renew', { id: job, generation: 1 })).toThrow('Audience changed')
  expect(jobState().state).toBe('blocked')
  expect(actor).not.toBe(other)
})

test('a later job timestamp cannot extend the decision, even before the next worker poll', () => {
  const { send, job, wait } = fixture()
  wait(Date.now() - day - 1)
  run('UPDATE jobs SET updated=? WHERE id=?', Date.now(), job)
  expect(() => send('decline', { id: job, generation: 1 })).toThrow('expired')
})

test('revocation closes the outstanding decision even before delivery', () => {
  const { send, job, target, decision, wait } = fixture()
  const other = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', other, 'Other')
  run("INSERT INTO members VALUES(?,?,'editor')", target, other)
  wait(Date.now())
  expect(decision().state).toBe('pending')
  send('role', { person: other, role: 'remove' }, target)
  expect(decision().state).toBe('invalidated')
  expect(() => send('renew', { id: job, generation: 1 })).toThrow()
  expect(() => send('share', { id: job, generation: 1, anchors: [1] })).toThrow()
  expect(documentHeads(target)).toEqual([])
})

test('correction fences stale approval, preserves the chosen subset on renewal and cannot redirect accepted work', () => {
  const { actor, source, send, doc, target } = fixture()
  const extra = send('save', { title: 'Extra', body: 'Excluded', base: 0 }, source).id
  const next = send('create', { name: 'Release' }).id
  const job = send('ask', { text: 'Review Brief and copy the findings to Plan' }).job
  const wait = (at: number) =>
    run("UPDATE jobs SET state='waiting',updated=?,findings='[]' WHERE id=?", at, job)
  wait(Date.now())
  const data = { id: job, generation: 1, target: next, targetEpoch: 1, docs: [doc] }
  for (const change of [
    { docs: [] },
    { docs: [id()] },
    { targetEpoch: 2 },
    { docs: [doc, doc] },
    { target: source },
  ]) {
    expect(() => send('correct', { ...data, ...change })).toThrow()
  }
  send('correct', data)
  expect(() => send('correct', data)).toThrow()
  expect(one('SELECT state FROM review_decisions WHERE job=? AND generation=1', job).state).toBe(
    'invalidated',
  )
  const current = () => one('SELECT * FROM jobs WHERE id=?', job)
  expect(current()).toMatchObject({ generation: 2, target: next, state: 'queued', findings: null })
  wait(Date.now())
  expect(() => send('share', { id: job, generation: 1, anchors: [1] })).toThrow()
  expect(documentHeads(target)).toHaveLength(0)
  expect(() => send('correct', { ...data, generation: 2, docs: [extra] })).toThrow()
  wait(Date.now() - day - 1)
  run('UPDATE review_decisions SET expires=1 WHERE job=?', job)
  reconcile()
  send('renew', { id: job, generation: 2 })
  expect(JSON.parse(current().inputs).docs).toEqual([{ id: doc, head: 1 }])
  wait(Date.now())
  send('decline', { id: job, generation: 3 })
  expect(() => send('correct', { ...data, generation: 3, target: null })).toThrow()
  expect(current().target).toBeNull()
})

test('a chat correction offers matching reviews once, never starts a new job and rejects a stale choice', () => {
  const { actor, source, send } = fixture()
  const keep = send('save', { title: 'Schedule', base: 0, body: 'Tuesday' }, source).id
  const oneJob = send('ask', { text: 'Review Brief and copy findings to Plan' }).job
  const twoJob = send('ask', { text: 'Review Brief' }).job
  const request = { text: 'Actually, only review the second document.', key: id() }
  const { message } = send('ask', request)
  expect(send('ask', request).message).toBe(message)
  const view = () => snapshot({ id: actor, active: 1 }).sections![0]
  const turn = () => view().messages.find((m: any) => m.id === message)
  expect(view().jobs).toHaveLength(3)
  expect(turn().corrections.map((c: any) => c.id)).toEqual([twoJob, oneJob])
  const data = { message, id: oneJob, generation: 1, key: id() }
  expect(() => send('narrow', { ...data, generation: 2 })).toThrow()
  send('narrow', data)
  send('narrow', data)
  expect(() => send('narrow', { message, id: twoJob, generation: 1 })).toThrow()
  expect(turn().corrections).toBeUndefined()
  expect(view().jobs.find((j: any) => j.id === oneJob).reviewScope.docs).toEqual([{ id: keep, head: 1 }])
  expect(view().jobs.find((j: any) => j.id === twoJob).generation).toBe(1)
})

test('private proposals can be dismissed and never follow a changed review or another actor', () => {
  const { actor, source, send, doc } = fixture()
  send('save', { title: 'Appendix', base: 0, body: 'Later' }, source)
  const job = send('ask', { text: 'Review Brief' }).job
  const request = () => send('ask', { text: 'Just check the last file' }).message
  const message = request()
  const choice = { message, id: job, generation: 1 }
  const stranger = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', stranger, 'Other')
  expect(() => command(stranger, { action: 'narrow', scope: stranger, key: id(), ...choice })).toThrow()
  send('narrow', { message, id: null })
  expect(() => send('narrow', choice)).toThrow()
  const waiting = request()
  send('correct', { id: job, generation: 1, target: null, docs: [doc] })
  expect(() => send('narrow', { ...choice, message: waiting })).toThrow()
  const turns = snapshot({ id: actor, active: 1 }).sections![0].messages
  expect(turns.find((m: any) => m.id === waiting).corrections).toBeUndefined()
  expect(turns.find((m: any) => m.id === message).answer).toContain('Kept')
  expect(one('SELECT generation FROM jobs WHERE id=?', job).generation).toBe(2)
})

test('a pending choice and its queued review stay reachable after 100 other turns', () => {
  const { actor, source, send } = fixture()
  send('save', { title: 'Second', body: 'Appendix', base: 0 }, source)
  const job = send('ask', { text: 'Review Brief' }).job
  const { message } = send('ask', { text: 'Actually only review the first document' })
  for (let i = 0; i < 101; i++) send('ask', { text: 'What does this mean?' })
  const view = snapshot({ id: actor, active: 1 }).sections![0]
  expect(view.messages.find((m: any) => m.id === message)?.corrections[0].id).toBe(job)
})
