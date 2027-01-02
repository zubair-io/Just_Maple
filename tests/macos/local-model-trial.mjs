import { createHash, createPublicKey, verify } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const cancel = process.argv.includes('--cancel')
const stream = process.argv.includes('--stream')
let model = 'test-local'
if (!cancel && !stream) {
  const catalog = await fetch('http://127.0.0.1:11434/v1/models', { signal: AbortSignal.timeout(5000) })
  if (!catalog.ok) throw Error('Start local Ollama before this Mac trial')
  model = (await catalog.json()).data?.[0]?.id
  if (!model) throw Error('Install one Ollama model before this Mac trial')
}

const temporary = mkdtempSync(join(tmpdir(), 'jm-mac-model-'))
const binary = join(temporary, 'local-model-trial')
const compile = spawnSync('swiftc', ['-DDEBUG', '-o', binary,
  join(root, 'src/apple/JustMaple/MacAgentDevice.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSource.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSandbox.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSearch.swift'),
  join(root, 'src/apple/JustMaple/MacCodeDependencies.swift'),
  join(root, 'src/apple/JustMaple/MacCodePublisher.swift'),
  join(root, 'src/apple/JustMaple/NativeExchange.swift'),
  join(root, 'tests/macos/local-model-trial.swift')], { encoding: 'utf8' })
if (compile.status !== 0) throw Error(compile.stderr || 'Swift trial did not compile')

let device, key, nonce = new Set(), ready = false, stage = 0, done = false, failed = false
let chatStarted = 0, localCancelled = false, streamEnd = false, earlyChunk = false
const chunks = []
const events = []
const ids = ['models-' + crypto.randomUUID(), 'chat-' + crypto.randomUUID()]
const leases = [crypto.randomUUID(), crypto.randomUUID()]
const trial = Bun.serve({ hostname: 'localhost', port: 0, async fetch(req) {
  const path = new URL(req.url).pathname
  if ((cancel || stream) && path === '/v1/models') return Response.json({ data: [{ id: model }] })
  if (stream && path === '/v1/chat/completions') {
    if ((await req.json()).stream !== true) {
      failed = true
      return new Response('Streaming was not requested', { status: 400 })
    }
    const packet = (value) => 'data: ' + JSON.stringify(value) + '\n\n'
    const response = new ReadableStream({ start(controller) {
      controller.enqueue(packet({ choices: [{ delta: { content: 'A'.repeat(1200) } }] }))
      setTimeout(() => {
        streamEnd = true
        controller.enqueue(packet({ choices: [{ delta: { content: 'B'.repeat(1200) },
          finish_reason: 'stop' }] }))
        controller.enqueue(packet({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 15 } }))
        controller.enqueue('data: [DONE]\n\n')
        controller.close()
      }, 1200)
    } })
    return new Response(response, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  if (cancel && path === '/v1/chat/completions') {
    chatStarted = Date.now()
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 15000)
      req.signal.addEventListener('abort', () => {
        localCancelled = true
        clearTimeout(timer)
        resolve()
      }, { once: true })
    })
    return Response.json({ choices: [{ message: { content: 'Late answer' } }] })
  }
  if (path === '/trial/register') {
    const body = await req.json()
    device = body.device
    key = createPublicKey({ key: Buffer.from(body.publicKey, 'base64'), format: 'der', type: 'spki' })
    events.push('registered')
    return Response.json({ registered: true })
  }
  if (path === '/trial/status') return Response.json({ done, failed })
  const body = Buffer.from(await req.arrayBuffer())
  const time = req.headers.get('X-JM-Time') || ''
  const proof = req.headers.get('X-JM-Nonce') || ''
  const message = `JM-device-v1\n${trial.url.origin}\nPOST\n${path}\n${time}\n${proof}\n${createHash('sha256').update(body).digest('hex')}`
  if (!key || req.headers.get('X-JM-Device') !== device || nonce.has(proof) ||
      Math.abs(Date.now() - Number(time)) > 30000 ||
      !verify('sha256', Buffer.from(message), key,
        Buffer.from(req.headers.get('X-JM-Signature') || '', 'base64url'))) {
    events.push('proof rejected ' + path)
    return Response.json({ error: 'Invalid device proof' }, { status: 401 })
  }
  nonce.add(proof)
  if (path === '/device/pulse') {
    ready = JSON.parse(body.toString()).modelReady === true
    events.push('pulse ' + ready)
    return Response.json({ at: Date.now() })
  }
  if (path === '/device/next') {
    if (stage < 2) events.push('next ' + stage)
    if (!ready || stage >= 2) return Response.json({ request: null })
    const index = stage++
    return Response.json({ request: {
      id: ids[index], lease: leases[index], purpose: index === 0 ? 'models' : 'chat',
      model: index === 1 ? model : null, deadline: Date.now() + 90000,
      payload: index === 1 ? JSON.stringify({ model, max_tokens: 4096,
        temperature: 0, reasoning_effort: 'low',
        messages: [{ role: 'user', content: 'Reply with exactly: Maple.' }] }) : '',
    } })
  }
  if (path === '/device/check') {
    const check = JSON.parse(body.toString())
    return Response.json({ active: ids.includes(check.id) &&
      leases[ids.indexOf(check.id)] === check.lease && !done && !failed &&
      (!cancel || check.id !== ids[1] || !chatStarted || Date.now() - chatStarted < 1500) })
  }
  if (path === '/device/chunk') {
    const chunk = JSON.parse(body.toString())
    if (chunk.id !== ids[1] || chunk.lease !== leases[1] ||
        chunk.sequence !== chunks.length || !chunk.text ||
        Buffer.byteLength(chunk.text) > 2048 || cancel) {
      failed = true
      return Response.json({ error: 'Unexpected model chunk' }, { status: 409 })
    }
    chunks.push(chunk.text)
    if (stream && !streamEnd) earlyChunk = true
    return Response.json({ accepted: true })
  }
  if (path === '/device/receipt') {
    const receipt = JSON.parse(body.toString())
    events.push('receipt ' + receipt.id + (receipt.error ? ' error' : ' result'))
    if (receipt.id === ids[0] && receipt.lease === leases[0] &&
        receipt.result?.data?.some((entry) => entry.id === model))
      return Response.json({ accepted: true })
    if (cancel && receipt.id === ids[1] && receipt.lease === leases[1] &&
        receipt.error === 'Local model unavailable') {
      done = true
      return Response.json({ accepted: true })
    }
    if (receipt.id === ids[1] && receipt.lease === leases[1] &&
        receipt.result?.choices?.[0]?.message?.content?.trim() &&
        receipt.result.choices[0].message.content === chunks.join('')) {
      done = true
      return Response.json({ accepted: true })
    }
    if (receipt.id === ids[1]) events.push('chat finish ' +
      JSON.stringify({ reason: receipt.result?.choices?.[0]?.finish_reason,
        length: receipt.result?.choices?.[0]?.message?.content?.length || 0,
        error: receipt.error || null }))
    failed = true
    return Response.json({ error: 'Unexpected model receipt' }, { status: 409 })
  }
  return new Response('Not found', { status: 404 })
} })

try {
  const child = spawn(binary, [trial.url.origin,
    cancel || stream ? trial.url.origin + '/v1' : 'http://127.0.0.1:11434/v1'],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = '', error = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { error += chunk })
  let timer
  const status = await Promise.race([
    new Promise((resolve) => child.on('exit', resolve)),
    new Promise((_, reject) => { timer = setTimeout(() => {
      child.kill()
      reject(Error('Mac model trial timed out'))
    }, 105000) }),
  ]).finally(() => clearTimeout(timer))
  if (status !== 0 || !done || (cancel && !localCancelled) || (stream && !earlyChunk)) throw Error((error || output || 'Mac model trial failed') +
    '\nTrial events: ' + events.join(', '))
  process.stdout.write(`${output.trim()} · ${cancel ? 'cancelled local request' : stream ? 'early streamed chunk' : model}\n`)
} finally {
  trial.stop(true)
  rmSync(temporary, { recursive: true, force: true })
}
