// Acquire before importing the store, migrating data or publishing the worker endpoint.
import './host-lease'
import { type AuditContext, recordDenial, expireDenials } from './denials'
import { attention, macAlerts, dispatch, subscribe, unsubscribe } from './notifications'
import { dueEstimate, estimate } from './spending'
import { events, stateFor, closeStreams } from './live'
import { SpaceChoice } from './space-choice'
import { presence } from './presence'
import { purge } from './purge'
import { transfer } from './ownership'
import { invalidate } from './api'
import { explainTransfer } from './transfer-proof'
import { revision } from './revisions'
import { recover, pick, blockClosed } from './scheduler'
import { search, versions } from './memory'
import { existsSync, writeFileSync, readFileSync, renameSync } from 'node:fs'
import { auth, who, draftKey } from './auth'
import { authenticateAgentDevice, updateAgentAvailability } from './agent-devices'
import { activeDeviceWork, appendDeviceChunk, completeDeviceWork, takeDeviceWork } from './device-work'
import { command } from './api'
import { controllers } from './work'
import { connect, connectDevice, disconnect, models, share as shareProvider, unshare as unshareProvider } from './providers'
import { db, word, dir, one, origin, Problem, requireThat, secret, id } from './store'
import { execute, next } from './inference'
import { attachJournal } from './journal'
import { bootstrapNotebooks, notebookHost } from './notebook-plugin'
import { boundedImageBody, readNotebookImage, saveNotebookImage } from './notebook-assets'
import { activeCodeJob, activeCodeTool, claimCodeJob, claimCodeTool, codeJobAction, codeJobEvidence, codeJobReceipt, codeJobs, codeToolReceipt, codeToolStatus, codingHost, queueCodeTool, revokeCodeSource } from './coding-plugin'
import { blockClosedCode, executeCode, nextCodeJob } from './code-agent'
import { blockClosedCodeReview, executeCodeReview, nextCodeReview } from './code-review'
import { activeCodePublication, approveCodePublication, claimCodePublication,
  codePublication, codePublicationReceipt, prepareCodePublication } from './code-publication'

const baseline = process.argv[2] === '--initialize-reviewed-original'
attachJournal(db, process.env.JM_RECOVERY_JOURNAL || dir + '/authority.sqlite', origin, undefined, baseline)
if (baseline) {
  db.close()
  console.log('Recovery journal ready. Make a new backup before launching.')
  process.exit(0)
}
bootstrapNotebooks()
const port = Number(process.env.PORT || 4381)
const workerFile = dir + '/worker.json'
const worker = existsSync(workerFile)
  ? JSON.parse(readFileSync(workerFile, 'utf8'))
  : { token: secret(), queue: 'jm-' + id() }
const json = (data: any) => Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
async function handle(req: Request, audit: AuditContext) {
  const url = new URL(req.url)
  const path = url.pathname
  if (path.startsWith('/internal/')) {
    requireThat(req.headers.get('Authorization') === 'Bearer ' + worker.token && req.method === 'POST')
    if (path === '/internal/next') return json(next())
    if (path === '/internal/dispatch') return json({ job: next(), code: nextCodeJob(),
      review: nextCodeReview(), estimate: dueEstimate() })
    const b: any = await req.json()
    if (path === '/internal/estimate') {
      estimate(word(b.attempt))
      return json({})
    }
    if (path === '/internal/closed') {
      blockClosed(b.id, b.generation)
      return json({})
    }
    if (path === '/internal/code-closed') {
      blockClosedCode(b.id, b.generation)
      return json({})
    }
    if (path === '/internal/code-step')
      return json({ state: await executeCode(b.id, b.generation) })
    if (path === '/internal/code-review-closed') {
      blockClosedCodeReview(b.id, b.generation)
      return json({})
    }
    if (path === '/internal/code-review-step')
      return json({ state: await executeCodeReview(b.id, b.generation) })
    requireThat(path === '/internal/run')
    if (
      one("SELECT 1 FROM jobs WHERE id=? AND generation=? AND state='queued'", b.id, b.generation) &&
      pick()?.id !== b.id
    )
      return json({ defer: true })
    await execute(b.id, b.generation)
    return json({})
  }
  requireThat(req.headers.get('host') === new URL(origin).host, 'Unexpected host', 403)
  if (path === '/device/pulse') {
    const proof = await authenticateAgentDevice(req, path)
    let availability: any = { modelReady: false }
    if (proof.body.length) {
      try { availability = JSON.parse(Buffer.from(proof.body).toString()) }
      catch { requireThat(false, 'Invalid device status', 400) }
    }
    requireThat(typeof availability?.modelReady === 'boolean' &&
      Object.keys(availability).length === 1, 'Invalid device status', 400)
    updateAgentAvailability(proof.person, proof.device, availability.modelReady)
    audit.actor = proof.person
    return json({ at: Date.now() })
  }
  if (path === '/device/next' || path === '/device/receipt' ||
      path === '/device/check' || path === '/device/chunk') {
    const proof = await authenticateAgentDevice(req, path)
    audit.actor = proof.person
    if (path === '/device/next') {
      requireThat(proof.body.length === 0, 'Unexpected device body', 400)
      return json({ request: takeDeviceWork(proof.device, proof.person) })
    }
    let receipt: unknown
    try { receipt = JSON.parse(Buffer.from(proof.body).toString()) }
    catch { requireThat(false, 'Invalid device receipt', 400) }
    if (path === '/device/check')
      return json(activeDeviceWork(proof.device, proof.person, receipt))
    if (path === '/device/chunk')
      return json(appendDeviceChunk(proof.device, proof.person, receipt))
    return json(completeDeviceWork(proof.device, proof.person, receipt))
  }
  if (path === '/device/code-source') {
    const proof = await authenticateAgentDevice(req, path)
    audit.actor = proof.person
    let offer: any
    try { offer = JSON.parse(Buffer.from(proof.body).toString()) }
    catch { requireThat(false, 'Invalid repository offer', 400) }
    return json(codingHost.invoke(proof.person, word(offer.space), offer.epoch,
      'coding', 'offer', { device: proof.device, root: offer.root,
        repository: offer.repository }, word(offer.key)))
  }
  if (path === '/device/code-next' || path === '/device/code-receipt' ||
      path === '/device/code-check') {
    const proof = await authenticateAgentDevice(req, path)
    audit.actor = proof.person
    if (path === '/device/code-next') {
      requireThat(proof.body.length === 0, 'Unexpected coding request body', 400)
      return json({ request: claimCodeJob(proof.person, proof.device) })
    }
    let receipt: any
    try { receipt = JSON.parse(Buffer.from(proof.body).toString()) }
    catch { requireThat(false, 'Invalid coding receipt', 400) }
    if (path === '/device/code-check')
      return json(activeCodeJob(proof.person, proof.device, receipt))
    return json(codeJobReceipt(proof.person, proof.device, receipt))
  }
  if (path === '/device/code-tool-next' || path === '/device/code-tool-check' ||
      path === '/device/code-tool-receipt') {
    const proof = await authenticateAgentDevice(req, path)
    audit.actor = proof.person
    if (path === '/device/code-tool-next') {
      requireThat(proof.body.length === 0, 'Unexpected coding tool body', 400)
      return json({ request: claimCodeTool(proof.person, proof.device) })
    }
    let receipt: any
    try { receipt = JSON.parse(Buffer.from(proof.body).toString()) }
    catch { requireThat(false, 'Invalid coding tool receipt', 400) }
    if (path === '/device/code-tool-check')
      return json(activeCodeTool(proof.person, proof.device, receipt))
    return json(codeToolReceipt(proof.person, proof.device, receipt))
  }
  if (path === '/device/code-publication-next' ||
      path === '/device/code-publication-check' ||
      path === '/device/code-publication-receipt') {
    const proof = await authenticateAgentDevice(req, path)
    audit.actor = proof.person
    if (path === '/device/code-publication-next') {
      requireThat(proof.body.length === 0, 'Unexpected publication request body', 400)
      return json({ request: claimCodePublication(proof.person, proof.device) })
    }
    let receipt: any
    try { receipt = JSON.parse(Buffer.from(proof.body).toString()) }
    catch { requireThat(false, 'Invalid publication receipt', 400) }
    if (path === '/device/code-publication-check')
      return json(activeCodePublication(proof.person, proof.device, receipt))
    return json(codePublicationReceipt(proof.person, proof.device, receipt))
  }
  const why = /^\/(work|messages)\/([a-f0-9-]{36})\/why$/.exec(path)
  const notebookAsset = /^\/notebooks\/assets\/([a-f0-9-]{36})$/.exec(path)
  if (notebookAsset && (req.method === 'GET' || req.method === 'POST')) {
    const site = req.headers.get('Sec-Fetch-Site')
    requireThat((!site || site === 'same-origin') &&
      (!req.headers.has('Origin') || req.headers.get('Origin') === origin), 'Wrong origin', 403)
    const me = who(req)
    requireThat(me?.active, 'Sign in again', 401)
    audit.actor = me.id
    if (req.method === 'GET') {
      const asset = readNotebookImage(me.id, notebookAsset[1])
      notebookHost.authorize(me.id, asset.space, asset.epoch, 'notebooks', 'read')
      return new Response(asset.bytes, { headers: {
        'Content-Type': asset.mime, 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'",
      } })
    }
    requireThat(req.headers.get('Origin') === origin, 'Wrong origin', 403)
    requireThat(one('SELECT 1 FROM clients WHERE session=? AND handle=?',
      me.session, word(req.headers.get('X-Maple-Device'))), 'Session changed', 409)
    const space = word(req.headers.get('X-Maple-Space'))
    const epoch = Number(req.headers.get('X-Maple-Epoch'))
    notebookHost.authorize(me.id, space, epoch, 'notebooks', 'save')
    const mime = word(req.headers.get('Content-Type'))
    return json(saveNotebookImage(me.id, space, epoch, notebookAsset[1], mime,
      await boundedImageBody(req)))
  }
  if ((path === '/events' || path === '/attention' || why) && req.method === 'GET') {
    const site = req.headers.get('Sec-Fetch-Site')
    requireThat(
      (!site || site === 'same-origin') &&
        (!req.headers.has('Origin') || req.headers.get('Origin') === origin),
      'Wrong origin',
      403,
    )
    const current = who(req)
    requireThat(current, 'Sign in again', 401)
    audit.actor = current.id
    if (path === '/attention') {
      requireThat(current.active)
      return json(attention(current, req.headers.get('X-Maple-Alert') ?? undefined))
    }
    if (why) {
      requireThat(current.active)
      return json(explainTransfer(current.id, why[1], why[2]))
    }
    return events(req, current)
  }
  if (req.method === 'GET') {
    const file = path === '/' ? 'index.html' : path.slice(1)
    requireThat(/^[a-zA-Z0-9_.-]+\.(js|html|css|woff2|wasm)$/.test(file))
    return new Response(Bun.file('dist/public/' + file), {
      headers: {
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      },
    })
  }
  const alerts = /^\/devices\/([a-f0-9-]{36})\/notifications$/.exec(path)
  if (alerts) {
    requireThat(
      req.headers.get('Origin') === origin && req.headers.get('Content-Type') === 'application/json',
      'Wrong origin',
      403,
    )
    const current = who(req)
    requireThat(current?.active, 'Sign in again', 401)
    audit.actor = current.id
    if (req.method === 'PUT') subscribe(current, alerts[1], await req.json())
    else if (req.method === 'DELETE') unsubscribe(current, alerts[1])
    else requireThat(false)
    return json({ ok: true })
  }
  const pulse = /^\/spaces\/([a-f0-9-]{36})\/presence$/.exec(path)
  requireThat(
    (pulse ? req.method === 'PUT' : req.method === 'POST') &&
      req.headers.get('Origin') === origin &&
      req.headers.get('content-type') === 'application/json',
    'Wrong origin',
    403,
  )
  const b: any = await req.json()
  const me = who(req)
  if (path === '/state')
    return json(me ? stateFor(me, b?.cursor) : {})
  if (path.startsWith('/auth/')) return auth(path.slice(6), b, me, req)
  requireThat(me?.active, 'Sign in again', 401)
  audit.actor = me.id
  audit.body = b
  if (path === '/mac-alerts') return json(macAlerts(me, b))
  if (pulse) {
    requireThat(
      one(
        'SELECT 1 FROM clients WHERE session=? AND handle=?',
        me.session,
        word(req.headers.get('X-Maple-Device')),
      ),
      'Session changed',
      409,
    )
    presence(me, pulse[1], b)
    return json({})
  }
  if (path === '/draft-key') {
    requireThat(
      one('SELECT 1 FROM clients WHERE session=? AND handle=?', me.session, word(b.device)),
      'Session changed',
      409,
    )
    return json({ key: draftKey(me) })
  }
  if (path === '/purge/preview' || path.endsWith('/purge')) return json(await purge(path, b, me))
  if (path.startsWith('/transfer/')) return json(await transfer(path.slice(10), b, me, invalidate))
  if (path === '/catalog') return json(await models(b.scope || me.id, me.id))
  if (path === '/provider') return json(await connect(me.id, word(b.scope), b, invalidate))
  if (path === '/provider/device') return json(await connectDevice(me.id, word(b.scope), b, invalidate))
  if (path === '/provider/disconnect')
    return json(disconnect(me.id, word(b.scope), b, invalidate))
  if (path === '/provider/share') return json(shareProvider(me.id, word(b.scope), b, invalidate))
  if (path === '/provider/unshare') return json(unshareProvider(me.id, word(b.scope), b, invalidate))
  if (path === '/doc') return json(revision(me.id, b.id, b.version))
  if (path === '/notebooks') {
    const scope = word(b.scope)
    const command = notebookHost.manifest('notebooks').commands.find((entry) => entry.name === b.action)
    requireThat(command, 'Notebook action unavailable', 404)
    if (command.mutates) requireThat(one('SELECT 1 FROM clients WHERE session=? AND handle=?',
      me.session, word(b.device)), 'Session changed', 409)
    return json(notebookHost.invoke(me.id, scope, b.epoch, 'notebooks', command.name, b, b.key))
  }
  if (path === '/coding/grant') {
    requireThat(one('SELECT 1 FROM clients WHERE session=? AND handle=?',
      me.session, word(b.device)), 'Session changed', 409)
    requireThat(typeof b.enabled === 'boolean', 'Choose coding access', 400)
    return json(codingHost.setGrant(me.id, word(b.scope), b.epoch, 'coding',
      b.enabled ? ['list', 'offer', 'request'] : []))
  }
  if (path === '/coding/sources') {
    if (b.action === 'revoke') return json(revokeCodeSource(me.id, word(b.source)))
    requireThat(b.action === 'list', 'Unknown coding action', 400)
    return json(codingHost.invoke(me.id, word(b.scope), b.epoch, 'coding', 'list', {}))
  }
  if (path === '/coding/jobs') {
    const scope = word(b.scope)
    if (b.action === 'list') return json(codeJobs(me.id, scope))
    if (b.action === 'evidence') return json(codeJobEvidence(me.id, scope, word(b.job)))
    requireThat(one('SELECT 1 FROM clients WHERE session=? AND handle=?',
      me.session, word(b.device)), 'Session changed', 409)
    if (b.action === 'request')
      return json(codingHost.invoke(me.id, scope, b.epoch, 'coding', 'request',
        { source: b.source, brief: b.brief }, word(b.key)))
    requireThat(b.action === 'authorize' || b.action === 'stop',
      'Unknown coding action', 400)
    return json(codeJobAction(me.id, word(b.job), b.action))
  }
  if (path === '/coding/publication') {
    const job = word(b.job)
    if (b.action === 'status') return json(codePublication(me.id, job))
    requireThat(b.action === 'approve' || b.action === 'review',
      'Unknown publication action', 400)
    requireThat(one('SELECT 1 FROM clients WHERE session=? AND handle=?',
      me.session, word(b.device)), 'Session changed', 409)
    if (b.action === 'review') return json(prepareCodePublication(me.id, job))
    return json(approveCodePublication(me.id, job, word(b.digest, 64),
      word(b.base, 100), word(b.title, 120)))
  }
  if (path === '/coding/tools') {
    const scope = word(b.scope), job = word(b.job)
    if (b.action === 'status')
      return json(codeToolStatus(me.id, scope, job, word(b.key)))
    requireThat(b.action === 'queue', 'Unknown coding tool action', 400)
    requireThat(one('SELECT 1 FROM clients WHERE session=? AND handle=?',
      me.session, word(b.device)), 'Session changed', 409)
    requireThat(one('SELECT 1 FROM code_jobs WHERE id=? AND space=?', job, scope),
      'Coding job unavailable', 404)
    return json(queueCodeTool(me.id, job, word(b.key), word(b.command), b.input))
  }
  if (path === '/search') return json(search(me.id, b.scope, word(b.q, 200)))
  if (path === '/versions') return json(versions(me.id, b.scope, b.id))
  requireThat(path === '/command')
  if (b.device)
    requireThat(
      one('SELECT 1 FROM clients WHERE session=? AND handle=?', me.session, b.device),
      'Session changed. Check this request.',
      409,
    )
  return json(command(me.id, b))
}
const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  maxRequestBodySize: 10 * 1024 * 1024,
  idleTimeout: 200,
  async fetch(req) {
    const audit: AuditContext = {}
    try {
      return await handle(req, audit)
    } catch (e) {
      if (e instanceof SpaceChoice)
        return Response.json(
          { error: e.message, choice: e.choice },
          { status: e.status, headers: { 'Cache-Control': 'no-store' } },
        )
      if (e instanceof Problem) {
        try {
          recordDenial(audit, new URL(req.url).pathname, e.status)
        } catch {
          // Preserve the denial even if local diagnostics cannot be written.
          console.error('Unable to record access decision')
        }
        return Response.json({ error: e.message }, { status: e.status })
      }
      console.error(e instanceof Error ? e.name : 'Failed request')
      return Response.json({ error: 'Request failed. Check your connection and try again.' }, { status: 400 })
    }
  },
})
// Publish only after binding succeeds. Readers always see a complete file.
const staging = workerFile + '.' + id()
writeFileSync(staging, JSON.stringify({ ...worker, port }), { mode: 0o600, flag: 'wx' })
renameSync(staging, workerFile)
recover()
function maintainAudit() {
  try {
    expireDenials()
  } catch {
    console.error('Unable to prune access decisions')
  }
}
maintainAudit()
const auditTimer = setInterval(maintainAudit, 3600000)
let polling = false
const alertsTimer = setInterval(async () => {
  if (polling) return
  polling = true
  try {
    await dispatch()
  } catch {
    console.error('Notification check failed')
  } finally {
    polling = false
  }
}, 5000)
function shutdown() {
  clearInterval(auditTimer)
  clearInterval(alertsTimer)
  closeStreams()
  const drained = server.stop(false)
  for (const controller of controllers.values()) controller.abort()
  void drained.then(() => process.exit(0))
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
if (process.env.JM_START_ID) writeFileSync(dir + '/api.ready', process.env.JM_START_ID, { mode: 0o600 })
console.log('Just Maple listening on', origin)
