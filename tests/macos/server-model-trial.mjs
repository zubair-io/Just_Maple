import { generateKeyPairSync } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const temporary = mkdtempSync(join(tmpdir(), 'jm-server-model-'))
const binary = join(temporary, 'server-model-trial')
const marker = join(temporary, 'done')
const identityFile = join(temporary, 'device.json')
const portProbe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
const port = portProbe.port
portProbe.stop(true)
const home = `http://localhost:${port}`
process.env.JM_DATA = temporary
process.env.JM_ORIGIN = home

const catalog = await fetch('http://127.0.0.1:11434/v1/models',
  { signal: AbortSignal.timeout(5000) })
if (!catalog.ok) throw Error('Start local Ollama before this trial')
const model = (await catalog.json()).data?.[0]?.id
if (!model) throw Error('Install one Ollama model before this trial')

const compile = spawnSync('swiftc', ['-DDEBUG', '-o', binary,
  join(root, 'src/apple/JustMaple/MacAgentDevice.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSource.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSandbox.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSearch.swift'),
  join(root, 'src/apple/JustMaple/MacCodeDependencies.swift'),
  join(root, 'src/apple/JustMaple/MacCodePublisher.swift'),
  join(root, 'src/apple/JustMaple/NativeExchange.swift'),
  join(root, 'tests/macos/server-model-trial.swift')], { encoding: 'utf8' })
if (compile.status !== 0) throw Error(compile.stderr || 'Swift trial did not compile')

const { id, one, run } = await import('../../src/server/store.ts')
const { registerAgentDevice } = await import('../../src/server/agent-devices.ts')
const { connectDevice } = await import('../../src/server/providers.ts')
const { command, invalidate } = await import('../../src/server/api.ts')
const { execute } = await import('../../src/server/inference.ts')

const server = spawn('bun', ['src/server/main.ts'], {
  cwd: root, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
})
let serverError = ''
server.stderr.on('data', (chunk) => { serverError += chunk })
let mac
let macError = ''
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
try {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error('Bun server exited: ' + serverError)
    try {
      const response = await fetch(home + '/device/next', { method: 'POST' })
      if (response.status === 401) break
    } catch { /* Wait for the production listener. */ }
    await pause(50)
  }
  const person = id(), credential = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Trial member')
  run('INSERT INTO credentials VALUES(?,?,?,0)', credential, person, new Uint8Array(1))
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' })
  const device = registerAgentDevice(person, credential, 'Trial Mac', publicKey).device
  const privateKey = pair.privateKey.export({ format: 'jwk' })
  writeFileSync(identityFile, JSON.stringify({ device,
    key: Buffer.from(privateKey.d, 'base64url').toString('base64') }), { mode: 0o600 })
  mac = spawn(binary, [home, 'http://127.0.0.1:11434/v1', identityFile, marker],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  mac.stderr.on('data', (chunk) => { macError += chunk })
  for (let i = 0; i < 100; i++) {
    if (mac.exitCode !== null) throw Error('Mac device exited: ' + macError)
    if (one('SELECT model_ready FROM agent_devices WHERE id=?', device)?.model_ready) break
    await pause(100)
  }
  if (!one('SELECT model_ready FROM agent_devices WHERE id=?', device)?.model_ready)
    throw Error('Mac device did not become model-ready: ' + macError)

  const connection = await connectDevice(person, person, { key: id(), device }, invalidate)
  if (!connection.models.includes(model)) throw Error('Production device catalog omitted the local model')
  run('INSERT INTO allowances VALUES(?,?)', person, 100000)
  command(person, { key: id(), scope: person, action: 'model', model })
  const { job } = command(person, { key: id(), scope: person, action: 'ask',
    text: 'Say hello in one short sentence.' })
  await execute(job, 1)
  const result = one('SELECT state,detail FROM jobs WHERE id=?', job)
  if (result?.state !== 'ready' || !result.detail?.trim())
    throw Error('Chat did not finish: ' + JSON.stringify(result) + ' ' + macError)
  const usage = one('SELECT actual,credential_owner FROM calls WHERE job=?', job)
  if (usage?.credential_owner !== person || usage.actual == null)
    throw Error('Mac result was not attributed and metered')
  writeFileSync(marker, '')
  if (mac.exitCode === null)
    await Promise.race([new Promise((resolve) => mac.once('exit', resolve)), pause(5000)])
  if (mac.exitCode !== 0) throw Error('Mac trial did not cleanly stop: ' + macError)
  process.stdout.write(`Production Bun → Mac → ${model} → chat passed; ${usage.actual} tokens measured\n`)
} finally {
  writeFileSync(marker, '')
  if (mac && mac.exitCode === null) {
    await Promise.race([new Promise((resolve) => mac.once('exit', resolve)), pause(5000)])
    if (mac.exitCode === null) mac.kill()
  }
  server.kill('SIGTERM')
  await Promise.race([new Promise((resolve) => server.once('exit', resolve)), pause(5000)])
  if (server.exitCode === null) server.kill()
  rmSync(temporary, { recursive: true, force: true })
}
