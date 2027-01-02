import { expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import './home'

const { id, one, run } = await import('../../src/server/store')
const { registerAgentDevice, revokeAgentDevice } = await import('../../src/server/agent-devices')
const { queueDeviceWork, takeDeviceWork, activeDeviceWork, completeDeviceWork, waitDeviceWork } =
  await import('../../src/server/device-work')
const { connectDevice, share, transport } = await import('../../src/server/providers')
const { command, invalidate } = await import('../../src/server/api')

const person = id(), credential = id()
run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Model owner')
run('INSERT INTO credentials VALUES(?,?,?,0)', credential, person, new Uint8Array(1))
const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
  .export({ format: 'der', type: 'spki' }) as Buffer
const { device } = registerAgentDevice(person, credential, 'Mac', key)
run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), device)

test('one bounded device request is claimed and receipted once', async () => {
  const work = { device, owner: person, actor: person, scope: person,
    epoch: 1, purpose: 'models' as const }
  const id = queueDeviceWork(work)
  const claimed = takeDeviceWork(device, person)
  expect(claimed).toMatchObject({ id, purpose: 'models', scope: person })
  expect(takeDeviceWork(device, person)).toBeNull()
  const receipt = { id, lease: claimed.lease, result: { data: [{ id: 'local-model' }] } }
  expect(completeDeviceWork(device, person, receipt)).toEqual({ accepted: true })
  expect(completeDeviceWork(device, person, receipt)).toEqual({ accepted: true })
  expect(() => completeDeviceWork(device, person, { ...receipt, result: {} })).toThrow()
  expect(await waitDeviceWork(id)).toEqual(receipt.result)
})

test('a revoked device cannot claim queued work or return a late receipt', async () => {
  const id = queueDeviceWork({ device, owner: person, actor: person, scope: person,
    epoch: 1, purpose: 'models' })
  revokeAgentDevice(person, device)
  expect(takeDeviceWork(device, person)).toBeNull()
  await expect(waitDeviceWork(id)).rejects.toThrow()
  expect(one('SELECT state FROM device_work WHERE id=?', id).state).toBe('failed')
})

test('access lost after claim rejects the Mac reply and stops the waiter', async () => {
  const activeKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }) as Buffer
  const active = registerAgentDevice(person, credential, 'Another Mac', activeKey).device
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), active)
  const id = queueDeviceWork({ device: active, owner: person, actor: person, scope: person,
    epoch: 1, purpose: 'models' })
  const claim = takeDeviceWork(active, person)
  expect(activeDeviceWork(active, person, { id, lease: claim.lease })).toEqual({ active: true })
  revokeAgentDevice(person, active)
  expect(activeDeviceWork(active, person, { id, lease: claim.lease })).toEqual({ active: false })
  expect(() => completeDeviceWork(active, person,
    { id, lease: claim.lease, result: { data: [{ id: 'untrusted' }] } })).toThrow()
  await expect(waitDeviceWork(id)).rejects.toThrow()
  expect(one('SELECT state FROM device_work WHERE id=?', id).state).toBe('failed')
})

test('a claimed Mac failure has one idempotent receipt and returns promptly', async () => {
  const activeKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }) as Buffer
  const active = registerAgentDevice(person, credential, 'Retry Mac', activeKey).device
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), active)
  const id = queueDeviceWork({ device: active, owner: person, actor: person, scope: person,
    epoch: 1, purpose: 'models' })
  const claim = takeDeviceWork(active, person)
  const receipt = { id, lease: claim.lease, error: 'Local model unavailable' }
  expect(completeDeviceWork(active, person, receipt)).toEqual({ accepted: true })
  expect(completeDeviceWork(active, person, receipt)).toEqual({ accepted: true })
  await expect(waitDeviceWork(id)).rejects.toThrow('Local model unavailable')
})

test('a Mac going offline releases queued work with a visible reason', async () => {
  const publicKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }) as Buffer
  const offline = registerAgentDevice(person, credential, 'Offline Mac', publicKey).device
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), offline)
  const key = queueDeviceWork({ device: offline, owner: person, actor: person, scope: person,
    epoch: 1, purpose: 'models' })
  const claim = takeDeviceWork(offline, person)
  expect(claim?.id).toBe(key)
  run('UPDATE agent_devices SET model_ready=0 WHERE id=?', offline)
  await expect(waitDeviceWork(key)).rejects.toThrow('The Mac model is offline')
  expect(one('SELECT state,error FROM device_work WHERE id=?', key)).toMatchObject({
    state: 'failed', error: 'The Mac model is offline. Open Just Maple on that Mac.',
  })
  expect(activeDeviceWork(offline, person, { id: key, lease: claim.lease })).toEqual({ active: false })
})

test('a Mac connection is discovered personally and shared with one Space', async () => {
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }) as Buffer
  const mac = registerAgentDevice(person, credential, 'Sharing Mac', key).device
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), mac)
  const space = command(person, { key: id(), scope: person, action: 'create', name: 'Shared' }).id
  const connecting = connectDevice(person, person, { key: id(), device: mac }, invalidate)
  let request: any = null
  for (let i = 0; i < 20 && !request; i++) {
    request = takeDeviceWork(mac, person)
    if (!request) await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(request).toMatchObject({ purpose: 'models', scope: person })
  completeDeviceWork(mac, person, { id: request.id, lease: request.lease,
    result: { data: [{ id: 'local-model' }] } })
  expect((await connecting).models).toEqual(['local-model'])
  expect(transport(person).device).toBe(mac)
  share(person, space, { key: id(), connection: person }, invalidate)
  expect(transport(space)).toMatchObject({ device: mac, owner: person, connection: person })
  expect(one('SELECT endpoint FROM provider_connections WHERE scope=?', person).endpoint)
    .toBe('jm-device://' + mac)
})
