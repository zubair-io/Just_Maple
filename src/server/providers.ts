import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { Problem, access, all, db, dir, event, hash, one, origin, requireThat, run } from './store'
import { queueDeviceWork, readyDevice, waitDeviceWork } from './device-work'

const local = 'http://127.0.0.1:11434/v1'
const devicePrefix = 'jm-device://'
const deviceEndpoint = (target: string) => target.startsWith(devicePrefix)
const displayEndpoint = (target: string) => deviceEndpoint(target) ? 'Local model on Mac' : target
export const localAvailable = new URL(origin).hostname === 'localhost'
export const anthropicCompatible = (target: string) => new URL(target).hostname === 'api.anthropic.com'
export const providerHeaders = (target: string): Record<string, string> =>
  anthropicCompatible(target) ? { 'anthropic-version': '2026-10-21' } : {}
const keyFile = dir + '/provider.key'
db.exec(`CREATE TABLE IF NOT EXISTS provider_connections(
 scope TEXT PRIMARY KEY,endpoint TEXT NOT NULL,credential BLOB NOT NULL,version INTEGER NOT NULL
)`)
db.exec(
  `CREATE TABLE IF NOT EXISTS provider_receipts(actor TEXT,id TEXT,scope TEXT,digest TEXT,result TEXT,PRIMARY KEY(actor,id))`,
)
db.transaction(() => {
  if (!db.query('PRAGMA table_info(provider_connections)').all().some((column: any) => column.name === 'owner'))
    db.exec('ALTER TABLE provider_connections ADD COLUMN owner TEXT')
  db.exec('CREATE TABLE IF NOT EXISTS provider_shares(space TEXT PRIMARY KEY, connection TEXT NOT NULL)')
  db.exec(`CREATE TABLE IF NOT EXISTS provider_activity(
    id INTEGER PRIMARY KEY AUTOINCREMENT,space TEXT,actor TEXT,action TEXT,host TEXT,at INTEGER
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS provider_activity_space ON provider_activity(space,id DESC)')
  db.exec('DROP TRIGGER IF EXISTS revoke_provider_share')
  db.exec(`CREATE TRIGGER revoke_provider_share AFTER DELETE ON members BEGIN
    INSERT INTO provider_activity(space,actor,action,host,at)
      SELECT old.space,old.person,'left','',unixepoch()*1000 WHERE EXISTS
        (SELECT 1 FROM provider_shares g JOIN provider_connections c ON c.scope=g.connection
         WHERE g.space=old.space AND c.owner=old.person);
    UPDATE spaces SET model=NULL WHERE id=old.space AND EXISTS
      (SELECT 1 FROM provider_shares g JOIN provider_connections c ON c.scope=g.connection
       WHERE g.space=old.space AND c.owner=old.person);
    DELETE FROM allowances WHERE scope=old.space AND EXISTS
      (SELECT 1 FROM provider_shares g JOIN provider_connections c ON c.scope=g.connection
       WHERE g.space=old.space AND c.owner=old.person);
    DELETE FROM provider_shares WHERE space=old.space AND connection IN
      (SELECT scope FROM provider_connections WHERE owner=old.person);
  END`)
  run('UPDATE provider_connections SET owner=scope WHERE owner IS NULL AND scope IN (SELECT id FROM people)')
  run(`UPDATE provider_connections SET owner=(SELECT person FROM members WHERE space=scope AND role='owner')
    WHERE owner IS NULL AND scope IN (SELECT id FROM spaces)`)
  run(`INSERT OR IGNORE INTO provider_shares SELECT scope,scope FROM provider_connections
    WHERE scope IN (SELECT id FROM spaces) AND owner IS NOT NULL`)
}).immediate()
function key() {
  if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 })
  const bytes = readFileSync(keyFile)
  if (bytes.length !== 32) throw Error('Provider key unavailable')
  return bytes
}
function endpoint(input: unknown) {
  requireThat(typeof input === 'string' && input.length <= 500, 'Enter a provider URL', 400)
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw Error('Invalid provider URL')
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  requireThat(
    localAvailable ||
      (!isIP(url.hostname.replace(/^\[|\]$/g, '')) &&
        url.hostname !== 'localhost' &&
        !url.hostname.endsWith('.localhost') &&
        !url.hostname.endsWith('.local') &&
        !url.hostname.endsWith('.internal')),
    'Use a public HTTPS model endpoint', 400,
  )
  requireThat(
    url.protocol === 'https:' || (url.protocol === 'http:' && loopback),
    'Use HTTPS or local HTTP',
    400,
  )
  requireThat(
    !url.username && !url.password && !url.search && !url.hash,
    'Remove URL credentials and query',
    400,
  )
  requireThat(!url.pathname.includes('..'), 'Invalid provider path', 400)
  return url.href.replace(/\/$/, '')
}
function seal(value: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(), iv)
  return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()])
}
function open(blob: Uint8Array) {
  const bytes = Buffer.from(blob),
    cipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12))
  cipher.setAuthTag(bytes.subarray(bytes.length - 16))
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString()
}
function selected(scope: string) {
  return one(`SELECT c.* FROM provider_connections c JOIN people p ON p.id=c.owner AND p.active=1
    WHERE c.scope=? AND c.owner=?`, scope, scope) ||
    one(`SELECT c.* FROM provider_shares g JOIN provider_connections c ON c.scope=g.connection
      JOIN people p ON p.id=c.owner AND p.active=1
      JOIN members m ON m.space=g.space AND m.person=c.owner
      JOIN spaces s ON s.id=g.space AND s.archived=0
      WHERE g.space=?`, scope)
}
export function ownedConnections(actor: string) {
  return all('SELECT scope id,endpoint,version FROM provider_connections WHERE owner=? ORDER BY rowid', actor)
    .map((row) => ({ ...row, endpoint: displayEndpoint(row.endpoint) }))
}
export function recordProviderActivity(actor: string, space: string, action: string, target = '') {
  const host = target ? displayEndpoint(target) === target ? new URL(target).host : 'Mac device' : ''
  run('INSERT INTO provider_activity(space,actor,action,host,at) VALUES(?,?,?,?,?)',
    space, actor, action, host, Date.now())
}
export function providerOwner(scope: string) {
  return selected(scope)?.owner || null
}
export function binding(scope: string) {
  const row = selected(scope)
  return { endpoint: row ? displayEndpoint(row.endpoint) : (localAvailable ? local : ''),
    version: row?.version || 0, device: row && deviceEndpoint(row.endpoint) ?
      row.endpoint.slice(devicePrefix.length) : null,
    configured: !!row, localAvailable, owner: row?.owner || null, id: row?.scope || null }
}
export function transport(scope: string) {
  const row = selected(scope)
  requireThat(row || localAvailable, 'Connect a model provider for this Space', 409)
  if (row && deviceEndpoint(row.endpoint)) return {
    endpoint: row.endpoint, authorization: undefined, device: row.endpoint.slice(devicePrefix.length),
    owner: row.owner, connection: row.scope, version: row.version,
  }
  return {
    endpoint: row?.endpoint || local,
    authorization: row ? 'Bearer ' + open(row.credential) : undefined,
    device: undefined, owner: row?.owner, connection: row?.scope, version: row?.version,
  }
}
async function readCatalog(target: string, authorization: string | undefined, signal: AbortSignal) {
  let response: Response
  try {
    response = await fetch(target + '/models', {
      headers: { ...(authorization ? { Authorization: authorization } : {}), ...providerHeaders(target) },
      redirect: 'error',
      signal,
    })
  } catch {
    throw new Problem('Could not reach the model provider. Check its URL and try again.', 503)
  }
  requireThat(response.status !== 401 && response.status !== 403, 'Provider rejected the API key', 401)
  requireThat(response.status !== 404, 'This endpoint does not provide a model list', 503)
  requireThat(response.ok, 'Provider catalog unavailable', 503)
  const reader = response.body?.getReader()
  requireThat(reader, 'Invalid provider catalog', 503)
  const parts: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      requireThat(size <= 1024 * 1024, 'Provider catalog too large', 503)
      parts.push(value)
    }
  } catch {
    void reader.cancel().catch(() => {})
    throw new Problem('Provider model list could not be read', 503)
  }
  let data: any
  try {
    data = JSON.parse(Buffer.concat(parts).toString())
  } catch {
    throw new Error('Invalid provider catalog')
  }
  requireThat(Array.isArray(data.data), 'Invalid provider catalog', 503)
  return data.data
    .map((entry: any) => entry.id)
    .filter((id: any) => typeof id === 'string' && id.length <= 160)
}
async function catalogAt(target: string, authorization?: string) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      readCatalog(target, authorization, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Problem('Model provider took too long to respond. Try again.', 504))
        }, 8000)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    controller.abort()
  }
}
export async function models(scope: string, actor: string) {
  access(actor, scope)
  const remote = transport(scope)
  if (remote.device) {
    readyDevice(remote.owner, remote.device)
    const key = queueDeviceWork({ device: remote.device, owner: remote.owner,
      actor: remote.owner, scope: remote.owner, epoch: 1, purpose: 'models' })
    const result = await waitDeviceWork(key)
    requireThat(Array.isArray(result?.data), 'Invalid Mac model list', 503)
    return result.data.map((entry: any) => entry.id)
      .filter((name: any) => typeof name === 'string' && name.length <= 160)
  }
  return catalogAt(remote.endpoint, remote.authorization)
}
export async function connectDevice(actor: string, scope: string, input: any,
  changed: (scope: string) => void) {
  requireThat(actor === scope, 'Connect devices to your account first', 403)
  access(actor, scope, 'owner')
  const prior = recorded(actor, scope, input)
  if (prior.result) return prior.result
  const device = input.device
  requireThat(typeof device === 'string' && /^[a-f0-9-]{36}$/.test(device),
    'Choose a registered Mac', 400)
  readyDevice(actor, device)
  const key = queueDeviceWork({ device, actor, owner: actor, scope: actor,
    epoch: 1, purpose: 'models' })
  const catalog = await waitDeviceWork(key)
  requireThat(Array.isArray(catalog?.data), 'Invalid Mac model list', 503)
  const available = catalog.data.map((entry: any) => entry.id)
    .filter((name: any) => typeof name === 'string' && name.length <= 160)
  requireThat(available.length > 0, 'No local models found on this Mac', 409)
  const connection = input.connection || actor
  requireThat(typeof connection === 'string' && /^[a-f0-9-]{36}$/.test(connection),
    'Invalid connection', 400)
  return db.transaction(() => {
    access(actor, scope, 'owner')
    readyDevice(actor, device)
    const repeated = recorded(actor, scope, input)
    if (repeated.result) return repeated.result
    const current = one('SELECT owner FROM provider_connections WHERE scope=?', connection)
    requireThat(!current || current.owner === actor, 'Connection belongs to another person', 403)
    run(`INSERT INTO provider_connections(scope,endpoint,credential,version,owner) VALUES(?,?,?,1,?)
      ON CONFLICT(scope) DO UPDATE SET endpoint=excluded.endpoint,credential=excluded.credential,
      version=provider_connections.version+1`,
    connection, devicePrefix + device, seal(''), actor)
    if (connection === actor) run('UPDATE people SET model=NULL WHERE id=?', actor)
    for (const grant of all('SELECT space FROM provider_shares WHERE connection=?', connection)) {
      run('UPDATE spaces SET model=NULL WHERE id=?', grant.space)
      recordProviderActivity(actor, grant.space, 'update', devicePrefix + device)
      changed(grant.space)
    }
    changed(scope)
    event(actor, scope, 'provider')
    const result = { id: connection, endpoint: 'Local model on Mac', models: available }
    saveReceipt(actor, scope, input, prior.digest, result)
    return result
  }).immediate()
}
function recorded(actor: string, scope: string, input: any) {
  requireThat(typeof input.key === 'string' && /^[a-f0-9-]{36}$/.test(input.key), 'Missing request ID', 400)
  const digest = hash(JSON.stringify(input))
  const old = one('SELECT * FROM provider_receipts WHERE actor=? AND id=?', actor, input.key)
  if (old) {
    requireThat(old.scope === scope && old.digest === digest, 'Request ID reused', 409)
    return { result: JSON.parse(old.result), digest }
  }
  return { digest }
}
function saveReceipt(actor: string, scope: string, input: any, digest: string, result: any) {
  run(
    'INSERT INTO provider_receipts VALUES(?,?,?,?,?)',
    actor,
    input.key,
    scope,
    digest,
    JSON.stringify(result),
  )
}
export async function connect(actor: string, scope: string, input: any, changed: (scope: string) => void) {
  requireThat(actor === scope, 'Connect providers to your account first', 403)
  access(actor, scope, 'owner')
  const prior = recorded(actor, scope, input)
  if (prior.result) return prior.result
  const connection = input.connection || actor
  requireThat(typeof connection === 'string' && /^[a-f0-9-]{36}$/.test(connection), 'Invalid connection', 400)
  const existing = one('SELECT owner FROM provider_connections WHERE scope=?', connection)
  requireThat(!existing || existing.owner === actor, 'This connection belongs to another person', 403)
  const target = endpoint(input.endpoint)
  requireThat(
    typeof input.credential === 'string' && input.credential.length > 0 && input.credential.length <= 4096,
    'Enter an API key',
    400,
  )
  const available = await catalogAt(target, 'Bearer ' + input.credential)
  const result = { id: connection, endpoint: target, models: available }
  const sealed = seal(input.credential)
  return db
    .transaction(() => {
      access(actor, scope, 'owner')
      const current = one('SELECT owner FROM provider_connections WHERE scope=?', connection)
      requireThat(!current || current.owner === actor, 'This connection belongs to another person', 403)
      const repeated = recorded(actor, scope, input)
      if (repeated.result) return repeated.result
      run(
        `INSERT INTO provider_connections(scope,endpoint,credential,version,owner) VALUES(?,?,?,1,?)
      ON CONFLICT(scope) DO UPDATE SET endpoint=excluded.endpoint,credential=excluded.credential,
      version=provider_connections.version+1`,
        connection,
        target,
        sealed,
        actor,
      )
      if (connection === actor) run('UPDATE people SET model=NULL WHERE id=?', actor)
      for (const grant of all('SELECT space FROM provider_shares WHERE connection=?', connection)) {
        run('UPDATE spaces SET model=NULL WHERE id=?', grant.space)
        recordProviderActivity(actor, grant.space, 'update', target)
        changed(grant.space)
      }
      if (connection === actor) changed(scope)
      event(actor, scope, 'provider')
      saveReceipt(actor, scope, input, prior.digest, result)
      return result
    })
    .immediate()
}
export function disconnect(actor: string, scope: string, input: any, changed: (scope: string) => void) {
  requireThat(actor === scope, 'Only your account can remove its connection', 403)
  access(actor, scope, 'owner')
  const prior = recorded(actor, scope, input)
  if (prior.result) return prior.result
  const connection = input.connection || actor
  requireThat(typeof connection === 'string' && /^[a-f0-9-]{36}$/.test(connection), 'Invalid connection', 400)
  return db
    .transaction(() => {
      access(actor, scope, 'owner')
      requireThat(one('SELECT 1 FROM provider_connections WHERE scope=? AND owner=?', connection, actor),
        'Only the connection owner can remove it', 403)
      const repeated = recorded(actor, scope, input)
      if (repeated.result) return repeated.result
      const target = one('SELECT endpoint FROM provider_connections WHERE scope=?', connection).endpoint
      const grants = all('SELECT space FROM provider_shares WHERE connection=?', connection)
      run('DELETE FROM provider_shares WHERE connection=?', connection)
      run('DELETE FROM provider_connections WHERE scope=? AND owner=?', connection, actor)
      if (connection === actor) run('UPDATE people SET model=NULL WHERE id=?', actor)
      for (const grant of grants) {
        run('UPDATE spaces SET model=NULL WHERE id=?', grant.space)
        run('DELETE FROM allowances WHERE scope=?', grant.space)
        recordProviderActivity(actor, grant.space, 'disconnect', target)
        changed(grant.space)
      }
      if (connection === actor) changed(scope)
      event(actor, scope, 'provider')
      const result = { endpoint: localAvailable ? local : '' }
      saveReceipt(actor, scope, input, prior.digest, result)
      return result
    })
    .immediate()
}
export function share(actor: string, scope: string, input: any, changed: (scope: string) => void) {
  access(actor, scope)
  requireThat(actor !== scope, 'Choose a shared Space', 400)
  const prior = recorded(actor, scope, input)
  if (prior.result) return prior.result
  const connection = input.connection
  requireThat(typeof connection === 'string' &&
    one('SELECT 1 FROM provider_connections WHERE scope=? AND owner=?', connection, actor),
    'Choose one of your model connections', 403)
  return db.transaction(() => {
    access(actor, scope)
    const repeated = recorded(actor, scope, input)
    if (repeated.result) return repeated.result
    const current = one('SELECT connection FROM provider_shares WHERE space=?', scope)?.connection
    if (current !== connection) {
      run('INSERT INTO provider_shares VALUES(?,?) ON CONFLICT(space) DO UPDATE SET connection=excluded.connection', scope, connection)
      run('UPDATE spaces SET model=NULL WHERE id=?', scope)
      run('DELETE FROM allowances WHERE scope=?', scope)
      recordProviderActivity(actor, scope, current ? 'replace' : 'share',
        one('SELECT endpoint FROM provider_connections WHERE scope=?', connection).endpoint)
      changed(scope)
      event(actor, scope, 'provider')
    }
    const result = { connection }
    saveReceipt(actor, scope, input, prior.digest, result)
    return result
  }).immediate()
}
export function unshare(actor: string, scope: string, input: any, changed: (scope: string) => void) {
  access(actor, scope)
  requireThat(actor !== scope, 'Choose a shared Space', 400)
  const prior = recorded(actor, scope, input)
  if (prior.result) return prior.result
  return db.transaction(() => {
    const space = access(actor, scope)
    const current = one(`SELECT c.owner,c.endpoint FROM provider_shares g JOIN provider_connections c ON c.scope=g.connection
      WHERE g.space=?`, scope)
    requireThat(current && (current.owner === actor || space.role === 'owner'),
      'Only the connection owner or Space owner can remove it', 403)
    run('DELETE FROM provider_shares WHERE space=?', scope)
    run('UPDATE spaces SET model=NULL WHERE id=?', scope)
    run('DELETE FROM allowances WHERE scope=?', scope)
    recordProviderActivity(actor, scope, 'unshare', current.endpoint)
    changed(scope)
    event(actor, scope, 'provider')
    const result = { disconnected: true }
    saveReceipt(actor, scope, input, prior.digest, result)
    return result
  }).immediate()
}
