import { expect, test } from 'bun:test'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import './home'

const { id, origin, one, run } = await import('../../src/server/store')
const { auth } = await import('../../src/server/auth')
const {
  agentDevices, authenticateAgentDevice, deviceMessage, devicePublicKey,
  registerAgentDevice, revokeAgentDevice,
} = await import('../../src/server/agent-devices')

const person = id()
const stranger = id()
const credential = id()
const session = id()
run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Device owner')
run('INSERT INTO people VALUES(?,?,1,NULL)', stranger, 'Other person')
run('INSERT INTO credentials VALUES(?,?,?,0)', credential, person, new Uint8Array(1))
run('INSERT INTO sessions VALUES(?,?,?,?)', session, person, credential, Date.now() + 60000)
const me = { id: person, active: true, session }
const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }) as Buffer
const encodedKey = publicKey.toString('base64url')

function proof(device: string, body = new Uint8Array(), time = String(Date.now()), path = '/device/pulse') {
  const nonce = randomBytes(32).toString('base64url')
  const signature = sign('sha256', Buffer.from(deviceMessage('POST', path, time, nonce, body)),
    keys.privateKey).toString('base64url')
  return new Request(origin + path, {
    method: 'POST', body: body.length ? body : undefined,
    headers: { 'X-JM-Device': device, 'X-JM-Time': time,
      'X-JM-Nonce': nonce, 'X-JM-Signature': signature },
  })
}

test('a signed-in person must assert their current passkey before registering a device', async () => {
  const action = { kind: 'agentRegister', name: 'Mac', publicKey: encodedKey }
  await expect(auth('begin', action, null)).rejects.toThrow()
  await expect(auth('begin', action, { id: stranger, active: true, session })).rejects.toThrow()
  const started = await auth('begin', action, me)
  const options = await started.json() as any
  expect(options.options.allowCredentials.map((c: any) => c.id)).toEqual([credential])
  expect(() => devicePublicKey('bad')).toThrow()
  expect(() => devicePublicKey(encodedKey)).not.toThrow()
})

test('a device key is revocable and its proof cannot be replayed or altered', async () => {
  const { device } = registerAgentDevice(person, credential, 'Mac', publicKey)
  expect(() => registerAgentDevice(person, credential, 'Same key', publicKey)).toThrow()
  expect(agentDevices(person).some((item: any) => item.id === device)).toBe(true)
  const request = proof(device)
  expect((await authenticateAgentDevice(request, '/device/pulse')).person).toBe(person)
  await expect(authenticateAgentDevice(request, '/device/pulse')).rejects.toThrow()
  const altered = proof(device, new TextEncoder().encode('expected'))
  const bad = new Request(altered.url, { method: 'POST', body: 'changed', headers: altered.headers })
  await expect(authenticateAgentDevice(bad, '/device/pulse')).rejects.toThrow()
  await expect(authenticateAgentDevice(proof(device, undefined, String(Date.now() - 31000)),
    '/device/pulse')).rejects.toThrow()
  await expect(authenticateAgentDevice(proof(device, undefined, undefined, '/device/other'),
    '/device/pulse')).rejects.toThrow()
  expect(() => revokeAgentDevice(stranger, device)).toThrow()
  revokeAgentDevice(person, device)
  await expect(authenticateAgentDevice(proof(device), '/device/pulse')).rejects.toThrow()
})

test('removing an authorizing passkey revokes its device keys', async () => {
  const otherKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ format: 'der', type: 'spki' }) as Buffer
  const { device } = registerAgentDevice(person, credential, 'Second Mac', otherKey)
  run('DELETE FROM credentials WHERE id=?', credential)
  expect(one('SELECT revoked FROM agent_devices WHERE id=?', device).revoked).toBeNumber()
  await expect(authenticateAgentDevice(proof(device), '/device/pulse')).rejects.toThrow()
})
