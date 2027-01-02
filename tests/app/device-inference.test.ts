import { expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import './home'

const { id, one, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { execute } = await import('../../src/server/inference')
const { registerAgentDevice } = await import('../../src/server/agent-devices')
const { takeDeviceWork, completeDeviceWork, queueDeviceWork } = await import('../../src/server/device-work')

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
  completeDeviceWork(device, person, { id: request.id, lease: request.lease, result: {
    choices: [{ message: { content: 'Hello from the Mac' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 24, completion_tokens: 5 },
  } })
  await executing
  expect(one('SELECT state,detail FROM jobs WHERE id=?', job)).toMatchObject({
    state: 'ready', detail: 'Hello from the Mac',
  })
  expect(one('SELECT actual,credential_owner FROM calls WHERE job=?', job)).toEqual({
    actual: 29, credential_owner: person,
  })
})
