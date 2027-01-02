import { expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import './home'

const { id, one, run } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { execute } = await import('../../src/server/inference')
const { registerAgentDevice } = await import('../../src/server/agent-devices')
const { takeDeviceWork, completeDeviceWork, queueDeviceWork, appendDeviceChunk, streamedAnswer } = await import('../../src/server/device-work')

test('a model answer from a registered Mac is checked and metered by the server', async () => {
  const person = id(), credential = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Model owner')
  run('INSERT INTO credentials VALUES(?,?,?,0)', credential, person, new Uint8Array(1))
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }) as Buffer
  const { device } = registerAgentDevice(person, credential, 'Mac', key)
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), device)
  run('INSERT INTO provider_connections(scope,endpoint,credential,version,owner) VALUES(?,?,?,?,?)',
    person, 'jm-device://' + device, new Uint8Array(), 1, person)
  run('UPDATE people SET model=? WHERE id=?', 'test-local', person)
  run('INSERT INTO allowances VALUES(?,?)', person, 100000)
  const { job } = command(person, { key: id(), scope: person, action: 'ask', text: 'Say hello' })
  const row = one('SELECT generation FROM jobs WHERE id=?', job)
  const executing = execute(job, row.generation)
  let request: any = null
  for (let i = 0; i < 40 && !request; i++) {
    request = takeDeviceWork(device, person)
    if (!request) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(request).toMatchObject({ purpose: 'chat', model: 'test-local', actor: person, scope: person })
  expect(JSON.parse(request.payload).messages[1].content).toContain('Say hello')
  const call = one('SELECT attempt FROM calls WHERE job=?', job)
  expect(queueDeviceWork({ device, owner: person, actor: person, scope: person,
    epoch: 1, purpose: 'chat', model: 'test-local', connection: person,
    version: 1, payload: request.payload, attempt: call.attempt })).toBe(request.id)
  expect(() => appendDeviceChunk(device, person, { id: request.id, lease: request.lease,
    sequence: 1, text: 'out of order' })).toThrow()
  expect(appendDeviceChunk(device, person, { id: request.id, lease: request.lease,
    sequence: 0, text: 'Hello from ' })).toEqual({ accepted: true })
  expect(appendDeviceChunk(device, person, { id: request.id, lease: request.lease,
    sequence: 0, text: 'Hello from ' })).toEqual({ accepted: true })
  expect(() => appendDeviceChunk(device, person, { id: request.id, lease: request.lease,
    sequence: 0, text: 'Changed' })).toThrow()
  expect(appendDeviceChunk(device, person, { id: request.id, lease: request.lease,
    sequence: 1, text: 'the Mac' })).toEqual({ accepted: true })
  expect(streamedAnswer(call.attempt)).toBe('Hello from the Mac')
  expect(snapshot({ id: person, active: 1 }).sections[0].jobs.find((j: any) => j.id === job).stream)
    .toBe('Hello from the Mac')
  expect(() => completeDeviceWork(device, person, { id: request.id, lease: request.lease,
    result: { choices: [{ message: { content: 'Different answer' } }] } })).toThrow()
  completeDeviceWork(device, person, { id: request.id, lease: request.lease, result: {
    choices: [{ message: { content: 'Hello from the Mac' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 24, completion_tokens: 5 },
  } })
  await executing
  expect(streamedAnswer(call.attempt)).toBe('')
  expect(snapshot({ id: person, active: 1 }).sections[0].jobs.find((j: any) => j.id === job).stream)
    .toBe('')
  expect(() => appendDeviceChunk(device, person, { id: request.id, lease: request.lease,
    sequence: 2, text: 'late' })).toThrow()
  expect(one('SELECT state,detail FROM jobs WHERE id=?', job)).toMatchObject({
    state: 'ready', detail: 'Hello from the Mac',
  })
  expect(one('SELECT actual,credential_owner FROM calls WHERE job=?', job)).toEqual({
    actual: 29, credential_owner: person,
  })
})

test('stopping a streamed Mac answer discards its draft and fences late chunks', async () => {
  const person = id(), credential = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Stopping owner')
  run('INSERT INTO credentials VALUES(?,?,?,0)', credential, person, new Uint8Array(1))
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }) as Buffer
  const { device } = registerAgentDevice(person, credential, 'Stopping Mac', key)
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), device)
  run('INSERT INTO provider_connections(scope,endpoint,credential,version,owner) VALUES(?,?,?,?,?)',
    person, 'jm-device://' + device, new Uint8Array(), 1, person)
  run('UPDATE people SET model=? WHERE id=?', 'test-local', person)
  run('INSERT INTO allowances VALUES(?,?)', person, 100000)
  const { job } = command(person, { key: id(), scope: person, action: 'ask', text: 'Say hello' })
  const executing = execute(job, 1)
  let request: any = null
  for (let i = 0; i < 40 && !request; i++) {
    request = takeDeviceWork(device, person)
    if (!request) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(request).toBeTruthy()
  appendDeviceChunk(device, person, { id: request.id, lease: request.lease,
    sequence: 0, text: 'Unverified draft' })
  const attempt = one('SELECT attempt FROM jobs WHERE id=?', job).attempt
  expect(streamedAnswer(attempt)).toBe('Unverified draft')
  command(person, { key: id(), scope: person, action: 'stop', id: job, generation: 1 })
  await executing
  expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('cancelled')
  expect(streamedAnswer(attempt)).toBe('')
  expect(() => appendDeviceChunk(device, person, { id: request.id, lease: request.lease,
    sequence: 1, text: 'late' })).toThrow()
})

test('a Mac disconnect during chat blocks the answer without claiming completion', async () => {
  const person = id(), credential = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Offline owner')
  run('INSERT INTO credentials VALUES(?,?,?,0)', credential, person, new Uint8Array(1))
  const publicKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }) as Buffer
  const { device } = registerAgentDevice(person, credential, 'Offline Mac', publicKey)
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), device)
  run('INSERT INTO provider_connections(scope,endpoint,credential,version,owner) VALUES(?,?,?,?,?)',
    person, 'jm-device://' + device, new Uint8Array(), 1, person)
  run('UPDATE people SET model=? WHERE id=?', 'test-local', person)
  run('INSERT INTO allowances VALUES(?,?)', person, 100000)
  const { job } = command(person, { key: id(), scope: person, action: 'ask', text: 'Say hello' })
  const executing = execute(job, 1)
  let request: any = null
  for (let i = 0; i < 40 && !request; i++) {
    request = takeDeviceWork(device, person)
    if (!request) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(request).toBeTruthy()
  run('UPDATE agent_devices SET model_ready=0 WHERE id=?', device)
  await executing
  expect(one('SELECT state,detail FROM jobs WHERE id=?', job)).toMatchObject({
    state: 'blocked', detail: 'The Mac model is offline. Open Just Maple on that Mac.',
  })
  expect(one('SELECT state FROM device_work WHERE id=?', request.id).state).toBe('failed')
})
