import { createHash, createPublicKey, verify } from 'node:crypto'
import { access, db, event, id, one, Problem, requireThat, run, word, origin } from './store'

db.exec(`
CREATE TABLE IF NOT EXISTS agent_devices(
  id TEXT PRIMARY KEY, person TEXT NOT NULL, credential TEXT NOT NULL,
  label TEXT NOT NULL, public_key BLOB NOT NULL, created INTEGER NOT NULL,
  last_seen INTEGER, revoked INTEGER, model_ready INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS agent_device_nonces(
  device TEXT NOT NULL, nonce TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(device,nonce));
CREATE UNIQUE INDEX IF NOT EXISTS agent_device_key ON agent_devices(public_key);
CREATE TRIGGER IF NOT EXISTS remove_agent_key AFTER DELETE ON credentials BEGIN
  UPDATE agent_devices SET revoked=unixepoch()*1000 WHERE credential=old.id AND revoked IS NULL;
END;
`)
if (!db.query('PRAGMA table_info(agent_devices)').all()
  .some((column: any) => column.name === 'model_ready'))
  db.exec('ALTER TABLE agent_devices ADD COLUMN model_ready INTEGER NOT NULL DEFAULT 0')

export function devicePublicKey(encoded: unknown) {
  requireThat(typeof encoded === 'string' && encoded.length <= 200 &&
    /^[A-Za-z0-9_-]+$/.test(encoded), 'Invalid device key', 400)
  let key
  try { key = createPublicKey({ key: Buffer.from(encoded, 'base64url'), format: 'der', type: 'spki' }) }
  catch { throw new Problem('Invalid device key', 400) }
  requireThat(key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1',
    'Use a P-256 device key', 400)
  return key.export({ format: 'der', type: 'spki' }) as Buffer
}

// Called only after a fresh assertion from the person's current passkey.
export function registerAgentDevice(person: string, credential: string, label: string, publicKey: Buffer) {
  access(person, person)
  requireThat(one('SELECT 1 FROM credentials WHERE id=? AND person=?', credential, person),
    'Passkey changed', 409)
  requireThat(!one('SELECT 1 FROM agent_devices WHERE public_key=?', publicKey),
    'Device key already registered', 409)
  const device = id()
  run('INSERT INTO agent_devices(id,person,credential,label,public_key,created) VALUES(?,?,?,?,?,?)',
    device, person, credential, word(label, 60), publicKey, Date.now())
  event(person, person, 'agent-device')
  return { device }
}

export function revokeAgentDevice(person: string, device: string) {
  access(person, person)
  requireThat(run('UPDATE agent_devices SET revoked=? WHERE id=? AND person=? AND revoked IS NULL',
    Date.now(), device, person).changes, 'Device unavailable', 409)
  event(person, person, 'agent-device')
  return { revoked: true }
}

export function agentDevices(person: string) {
  access(person, person)
  return db.query('SELECT id,label,created,last_seen,revoked,model_ready FROM agent_devices WHERE person=? ORDER BY created DESC')
    .all(person)
}

export function updateAgentAvailability(person: string, device: string, modelReady: boolean) {
  requireThat(run('UPDATE agent_devices SET model_ready=? WHERE id=? AND person=? AND revoked IS NULL',
    modelReady ? 1 : 0, device, person).changes, 'Device unavailable', 401)
}

export const deviceMessage = (method: string, path: string, time: string, nonce: string, body: Uint8Array) =>
  `JM-device-v1\n${origin}\n${method}\n${path}\n${time}\n${nonce}\n${createHash('sha256').update(body).digest('hex')}`

export async function authenticateAgentDevice(req: Request, expectedPath: string) {
  requireThat(req.method === 'POST' && new URL(req.url).pathname === expectedPath,
    'Wrong device request', 403)
  const device = word(req.headers.get('X-JM-Device'))
  const time = word(req.headers.get('X-JM-Time'), 16)
  const nonce = word(req.headers.get('X-JM-Nonce'), 43)
  const signature = word(req.headers.get('X-JM-Signature'), 128)
  requireThat(/^[a-f0-9-]{36}$/.test(device) && /^\d{13}$/.test(time) &&
    /^[A-Za-z0-9_-]{43}$/.test(nonce) && /^[A-Za-z0-9_-]{80,128}$/.test(signature) &&
    Math.abs(Date.now() - Number(time)) <= 30000, 'Invalid device proof', 401)
  const row = one(`SELECT d.person,d.public_key FROM agent_devices d JOIN people p ON p.id=d.person
    WHERE d.id=? AND d.revoked IS NULL AND p.active=1`, device)
  requireThat(row, 'Device unavailable', 401)
  const body = new Uint8Array(await req.arrayBuffer())
  requireThat(body.length <= 1_048_576, 'Device request too large', 413)
  const key = createPublicKey({ key: Buffer.from(row.public_key), format: 'der', type: 'spki' })
  requireThat(verify('sha256', Buffer.from(deviceMessage('POST', expectedPath, time, nonce, body)),
    key, Buffer.from(signature, 'base64url')), 'Invalid device proof', 401)
  db.transaction(() => {
    requireThat(one(`SELECT 1 FROM agent_devices d JOIN people p ON p.id=d.person
      WHERE d.id=? AND d.person=? AND d.revoked IS NULL AND p.active=1`,
      device, row.person), 'Device unavailable', 401)
    run('DELETE FROM agent_device_nonces WHERE at<?', Date.now() - 60000)
    requireThat(!one('SELECT 1 FROM agent_device_nonces WHERE device=? AND nonce=?', device, nonce),
      'Device proof already used', 409)
    run('INSERT INTO agent_device_nonces VALUES(?,?,?)', device, nonce, Date.now())
    run('UPDATE agent_devices SET last_seen=? WHERE id=? AND revoked IS NULL', Date.now(), device)
  }).immediate()
  return { device, person: row.person, body }
}
