import { access, db, hash, id, one, Problem, requireThat, run } from './store'
import './agent-devices'
import './scheduler'

export type DevicePurpose = 'models' | 'chat'
export type DeviceWork = {
  device: string
  actor: string
  owner: string
  scope: string
  epoch: number
  purpose: DevicePurpose
  model?: string
  connection?: string
  version?: number
  payload?: string
  attempt?: string
}

db.exec(`
CREATE TABLE IF NOT EXISTS device_work(
  id TEXT PRIMARY KEY, device TEXT NOT NULL, actor TEXT NOT NULL, owner TEXT NOT NULL,
  scope TEXT NOT NULL, epoch INTEGER NOT NULL, purpose TEXT NOT NULL,
  model TEXT, connection TEXT, version INTEGER, payload TEXT NOT NULL,
  attempt TEXT UNIQUE, state TEXT NOT NULL, lease TEXT, created INTEGER NOT NULL,
  deadline INTEGER NOT NULL, result TEXT, receipt_digest TEXT, error TEXT);
CREATE INDEX IF NOT EXISTS device_work_next ON device_work(device,state,created);
`)

function deviceIsReady(owner: string, device: string) {
  return one(`SELECT 1 FROM agent_devices WHERE id=? AND person=? AND revoked IS NULL
    AND model_ready=1 AND last_seen>?`, device, owner, Date.now() - 45000)
}

export function readyDevice(owner: string, device: string) {
  requireThat(deviceIsReady(owner, device), 'The Mac model is offline. Open Just Maple on that Mac.', 503)
}

function currentConnection(scope: string) {
  return one(`SELECT c.scope id,c.owner,c.version,c.endpoint FROM provider_connections c
    WHERE c.scope=? AND c.owner=?`, scope, scope) ||
    one(`SELECT c.scope id,c.owner,c.version,c.endpoint FROM provider_shares g
      JOIN provider_connections c ON c.scope=g.connection WHERE g.space=?`, scope)
}

function authorized(work: DeviceWork) {
  const reader = access(work.actor, work.scope)
  const owner = access(work.owner, work.scope)
  requireThat(reader && owner && !reader.archived && !owner.archived &&
    reader.epoch === work.epoch && owner.epoch === work.epoch,
  'Space access changed', 409)
  requireThat(one('SELECT 1 FROM agent_devices WHERE id=? AND person=? AND revoked IS NULL',
    work.device, work.owner), 'Device unavailable', 409)
  if (work.purpose === 'models') {
    requireThat(work.scope === work.owner && !work.connection && !work.model,
      'Model discovery must stay personal', 403)
  } else {
    const current = currentConnection(work.scope)
    const selected = one(work.scope === work.actor
      ? 'SELECT model FROM people WHERE id=?' : 'SELECT model FROM spaces WHERE id=?', work.scope)
    requireThat(work.connection && current?.id === work.connection &&
      current.owner === work.owner && current.version === work.version &&
      current.endpoint === 'jm-device://' + work.device && selected?.model === work.model,
    'Model connection changed', 409)
    requireThat(work.attempt && one(`SELECT 1 FROM jobs j JOIN calls c ON c.attempt=j.attempt
      WHERE j.id=c.job AND j.attempt=? AND j.actor=? AND j.source=?
      AND j.state='running' AND c.attempt=?`,
    work.attempt, work.actor, work.scope, work.attempt), 'Model work changed', 409)
  }
}

function asWork(row: any): DeviceWork {
  return { device: row.device, actor: row.actor, owner: row.owner, scope: row.scope,
    epoch: row.epoch, purpose: row.purpose, model: row.model ?? undefined,
    connection: row.connection ?? undefined, version: row.version ?? undefined,
    payload: row.payload, attempt: row.attempt ?? undefined }
}

export function queueDeviceWork(work: DeviceWork) {
  requireThat(work.purpose === 'models' || work.purpose === 'chat', 'Unknown device work', 400)
  const payload = work.payload || ''
  requireThat(Buffer.byteLength(payload) <= 65536, 'Model request too large', 413)
  return db.transaction(() => {
    authorized(work)
    if (work.attempt) {
      const prior = one('SELECT * FROM device_work WHERE attempt=?', work.attempt)
      if (prior) {
        requireThat(prior.device === work.device && prior.actor === work.actor &&
          prior.owner === work.owner && prior.scope === work.scope && prior.epoch === work.epoch &&
          prior.purpose === work.purpose && prior.model === work.model &&
          prior.connection === work.connection && prior.version === work.version &&
          prior.payload === payload, 'Model work changed', 409)
        return prior.id
      }
    }
    readyDevice(work.owner, work.device)
    const key = id()
    run(`INSERT INTO device_work VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'queued',NULL,?,?,NULL,NULL,NULL)`,
      key, work.device, work.actor, work.owner, work.scope, work.epoch, work.purpose,
      work.model || null, work.connection || null, work.version || null, payload,
      work.attempt || null, Date.now(), Date.now() + (work.purpose === 'models' ? 8000 : 120000))
    return key
  }).immediate()
}

export function takeDeviceWork(device: string, owner: string) {
  return db.transaction(() => {
    for (const row of db.query(`SELECT * FROM device_work WHERE device=? AND state='queued'
      ORDER BY created LIMIT 10`).all(device) as any[]) {
      try {
        requireThat(row.owner === owner && row.deadline > Date.now(), 'Request expired', 410)
        authorized(asWork(row))
      } catch (error) {
        run("UPDATE device_work SET state='failed',error=? WHERE id=? AND state='queued'",
          error instanceof Problem ? error.message : 'Device request invalid', row.id)
        continue
      }
      const lease = id()
      run("UPDATE device_work SET state='claimed',lease=? WHERE id=? AND state='queued'", lease, row.id)
      return { id: row.id, lease, purpose: row.purpose, model: row.model,
        scope: row.scope, actor: row.actor, connection: row.connection,
        version: row.version, epoch: row.epoch, deadline: row.deadline,
        payload: row.payload }
    }
    return null
  }).immediate()
}

export function activeDeviceWork(device: string, owner: string, input: any) {
  requireThat(typeof input?.id === 'string' && typeof input?.lease === 'string' &&
    /^[a-f0-9-]{36}$/.test(input.id) && /^[a-f0-9-]{36}$/.test(input.lease),
  'Invalid device request', 400)
  const row = one('SELECT * FROM device_work WHERE id=? AND device=? AND owner=? AND lease=?',
    input.id, device, owner, input.lease)
  if (!row || row.state !== 'claimed' || row.deadline <= Date.now()) return { active: false }
  try { authorized(asWork(row)) }
  catch { return { active: false } }
  return { active: true }
}

export function completeDeviceWork(device: string, owner: string, input: any) {
  requireThat(typeof input?.id === 'string' && typeof input?.lease === 'string' &&
    (typeof input?.error === 'string' ||
      (typeof input?.result === 'object' && input.result !== null)), 'Invalid device receipt', 400)
  requireThat(!input.error || (input.result === undefined &&
    ['Local model unavailable', 'Model returned invalid response', 'Model request expired']
      .includes(input.error)), 'Invalid device error', 400)
  const result = input.error ? null : JSON.stringify(input.result)
  requireThat(!result || Buffer.byteLength(result) <= 900000, 'Device receipt too large', 413)
  const digest = hash(result || input.error)
  return db.transaction(() => {
    const row = one('SELECT * FROM device_work WHERE id=? AND device=? AND owner=?',
      input.id, device, owner)
    requireThat(row && row.lease === input.lease, 'Device request changed', 409)
    if (row.state === 'completed' || (row.state === 'failed' && row.receipt_digest)) {
      requireThat(row.receipt_digest === digest, 'Device receipt changed', 409)
      return { accepted: true }
    }
    requireThat(row.state === 'claimed' && row.deadline > Date.now(),
      'Device request expired', 409)
    authorized(asWork(row))
    run("UPDATE device_work SET state=?,result=?,receipt_digest=?,error=? WHERE id=? AND state='claimed'",
      input.error ? 'failed' : 'completed', result, digest, input.error || null, row.id)
    return { accepted: true }
  }).immediate()
}

export async function waitDeviceWork(key: string, signal?: AbortSignal): Promise<any> {
  while (true) {
    const row = one('SELECT * FROM device_work WHERE id=?', key)
    requireThat(row, 'Device request unavailable', 409)
    if (row.state === 'completed') return JSON.parse(row.result)
    if (row.state === 'failed') throw new Problem(row.error || 'Mac model failed', 503)
    try { authorized(asWork(row)) }
    catch (error) {
      run("UPDATE device_work SET state='failed',error=? WHERE id=? AND state IN ('queued','claimed')",
        error instanceof Problem ? error.message : 'Access changed', key)
      throw error
    }
    if (signal?.aborted || row.deadline <= Date.now()) {
      run("UPDATE device_work SET state='failed',error=? WHERE id=? AND state IN ('queued','claimed')",
        signal?.aborted ? 'Model call stopped' : 'Mac model did not answer in time', key)
      throw new Problem(signal?.aborted ? 'Model call stopped' : 'Mac model did not answer in time', 504)
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
