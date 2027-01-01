import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { Problem, access, db, dir, event, hash, one, origin, requireThat, run } from './store'

const local = 'http://127.0.0.1:11434/v1'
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
export function binding(scope: string) {
  const row = one('SELECT * FROM provider_connections WHERE scope=?', scope)
  return { endpoint: row?.endpoint || (localAvailable ? local : ''), version: row?.version || 0, configured: !!row, localAvailable }
}
export function transport(scope: string) {
  const row = one('SELECT * FROM provider_connections WHERE scope=?', scope)
  requireThat(row || localAvailable, 'Connect a model provider for this Space', 409)
  return {
    endpoint: row?.endpoint || local,
    authorization: row ? 'Bearer ' + open(row.credential) : undefined,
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
  return catalogAt(remote.endpoint, remote.authorization)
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
export async function connect(actor: string, scope: string, input: any, changed: () => void) {
  access(actor, scope, 'owner')
  const prior = recorded(actor, scope, input)
  if (prior.result) return prior.result
  const target = endpoint(input.endpoint)
  requireThat(
    typeof input.credential === 'string' && input.credential.length > 0 && input.credential.length <= 4096,
    'Enter an API key',
    400,
  )
  const available = await catalogAt(target, 'Bearer ' + input.credential)
  const result = { endpoint: target, models: available }
  const sealed = seal(input.credential)
  return db
    .transaction(() => {
      access(actor, scope, 'owner')
      const repeated = recorded(actor, scope, input)
      if (repeated.result) return repeated.result
      run(
        `INSERT INTO provider_connections VALUES(?,?,?,1) ON CONFLICT(scope) DO UPDATE SET
      endpoint=excluded.endpoint,credential=excluded.credential,version=provider_connections.version+1`,
        scope,
        target,
        sealed,
      )
      if (actor === scope) run('UPDATE people SET model=NULL WHERE id=?', scope)
      else run('UPDATE spaces SET model=NULL WHERE id=?', scope)
      changed()
      event(actor, scope, 'provider')
      saveReceipt(actor, scope, input, prior.digest, result)
      return result
    })
    .immediate()
}
export function disconnect(actor: string, scope: string, input: any, changed: () => void) {
  access(actor, scope, 'owner')
  const prior = recorded(actor, scope, input)
  if (prior.result) return prior.result
  return db
    .transaction(() => {
      access(actor, scope, 'owner')
      const repeated = recorded(actor, scope, input)
      if (repeated.result) return repeated.result
      run('DELETE FROM provider_connections WHERE scope=?', scope)
      if (actor === scope) run('UPDATE people SET model=NULL WHERE id=?', scope)
      else run('UPDATE spaces SET model=NULL WHERE id=?', scope)
      changed()
      event(actor, scope, 'provider')
      const result = { endpoint: localAvailable ? local : '' }
      saveReceipt(actor, scope, input, prior.digest, result)
      return result
    })
    .immediate()
}
