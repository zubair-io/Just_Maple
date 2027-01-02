import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'

assert.equal(process.platform, 'darwin', 'The device proxy runs on a Mac')
const home = process.env.JM_TEST_ORIGIN
const address = home && new URL(home)
assert.ok(address && (address.protocol === 'https:' ||
  (address.protocol === 'http:' && address.hostname === 'localhost')),
  'Set JM_TEST_ORIGIN to the hosted HTTPS origin or a disposable localhost server')
assert.equal(process.env.JM_TEST_WRITE, 'create-device-and-call',
  'Set JM_TEST_WRITE=create-device-and-call to permit a synthetic account and model call')
const endpoint = process.env.JM_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1'
assert.match(endpoint, /^http:\/\/(127\.0\.0\.1|localhost):[0-9]+\/v1$/)
const catalogResponse = await fetch(endpoint + '/models', { signal: AbortSignal.timeout(5000) })
assert.equal(catalogResponse.status, 200, 'Start the local model before this trial')
const model = (await catalogResponse.json()).data?.[0]?.id
assert.ok(model, 'Install one Ollama model before this trial')

const root = resolve(import.meta.dirname, '../..')
const temporary = mkdtempSync(join(tmpdir(), 'jm-hosted-mac-'))
const app = join(temporary, 'HostedModelTrial.app')
const executable = join(app, 'Contents', 'MacOS', 'hosted-model-trial')
const bundle = 'app.justmaple.hostedmodeltrial.' + randomBytes(8).toString('hex')
const identityFile = join(temporary, 'device.json')
const marker = join(temporary, 'done')
mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
writeFileSync(join(app, 'Contents', 'Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundleExecutable</key><string>hosted-model-trial</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`)
const compile = spawnSync('swiftc', ['-DDEBUG', '-DJM_HOSTED_TRIAL', '-o', executable,
  join(root, 'src/apple/JustMaple/MacAgentDevice.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSource.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSandbox.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSearch.swift'),
  join(root, 'src/apple/JustMaple/MacCodeDependencies.swift'),
  join(root, 'src/apple/JustMaple/MacCodePublisher.swift'),
  join(root, 'src/apple/JustMaple/NativeExchange.swift'),
  join(root, 'tests/macos/server-model-trial.swift')], { encoding: 'utf8' })
assert.equal(compile.status, 0, compile.stderr || 'Swift device trial did not compile')
const checked = spawnSync(executable, ['--bundle-check'], { encoding: 'utf8' })
assert.equal(checked.status, 0, checked.stderr || 'Test app bundle was not recognized')
assert.equal(checked.stdout.trim(), bundle, 'The test must not use the signed app’s Keychain service')

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 393, height: 852 } })
page.setDefaultTimeout(15000)
const cdp = await page.context().newCDPSession(page)
await cdp.send('WebAuthn.enable')
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
  protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
  hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
} })
let mac
let macError = ''
let device
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const post = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: response.status, value: await response.json() }
}, { path, body })
const state = async () => (await post('/state', {})).value
try {
  await page.goto(home)
  await page.getByLabel('Your name').fill('Mac model test ' + randomBytes(4).toString('hex'))
  await page.getByRole('button', { name: 'Create account with passkey' }).click()
  await page.getByRole('button', { name: 'Continue without a model' }).click()
  const actor = (await state()).person.id

  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  const agent = { home, callback: 'app.justmaple.blackmaple.preview:/device',
    state: randomBytes(32).toString('base64url'), publicKey, label: 'Hosted model trial Mac' }
  await page.goto('about:blank')
  await page.goto(home + '/#agent=' + Buffer.from(JSON.stringify(agent)).toString('base64url'))
  await page.getByRole('heading', { name: 'Connect this Mac' }).waitFor()
  const finish = page.waitForResponse((response) => response.url() === home + '/auth/finish')
  await page.getByRole('button', { name: 'Verify and connect Mac' }).click()
  const registered = await finish
  assert.equal(registered.status(), 200)
  device = (await registered.json()).device
  assert.match(device, /^[a-f0-9-]{36}$/)
  const privateKey = pair.privateKey.export({ format: 'jwk' })
  writeFileSync(identityFile, JSON.stringify({ device,
    key: Buffer.from(privateKey.d, 'base64url').toString('base64') }), { mode: 0o600 })

  mac = spawn(executable, [home, endpoint, identityFile, marker],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  mac.stderr.on('data', (bytes) => { macError += bytes.toString().slice(0, 1200) })
  await page.goto('about:blank')
  await page.goto(home)
  let ready = false
  for (let attempt = 0; attempt < 60; attempt++) {
    if (mac.exitCode !== null) throw Error('Mac proxy stopped: ' + macError)
    ready = (await state()).agentDevices?.some((entry) => entry.id === device &&
      entry.model_ready && Date.now() - entry.last_seen < 45000)
    if (ready) break
    await pause(500)
  }
  assert.ok(ready, 'Mac did not advertise its model on the hosted pilot: ' + macError)

  const connected = await post('/provider/device',
    { key: crypto.randomUUID(), scope: actor, connection: actor, device })
  assert.equal(connected.status, 200, JSON.stringify(connected.value))
  assert.ok(connected.value.models.includes(model), 'Hosted catalog omitted the Mac model')
  for (const command of [{ action: 'allowance', limit: 100000 }, { action: 'model', model }]) {
    const response = await post('/command', { key: crypto.randomUUID(), scope: actor, ...command })
    assert.equal(response.status, 200, JSON.stringify(response.value))
  }

  const sent = page.waitForResponse((response) => response.url() === home + '/command' &&
    response.request().postDataJSON()?.action === 'ask')
  await page.locator('tr-composer textarea').fill('Reply with exactly: Maple.')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const answerRequest = await sent
  assert.equal(answerRequest.status(), 200, JSON.stringify(await answerRequest.json()))
  const job = (await answerRequest.json()).job
  assert.match(job, /^[a-f0-9-]{36}$/)
  let result
  for (let attempt = 0; attempt < 150; attempt++) {
    const snapshot = await state()
    result = snapshot.sections.find((section) => section.id === actor)?.jobs
      .find((entry) => entry.id === job)
    if (result?.state === 'ready' || result?.state === 'blocked') break
    await pause(1000)
  }
  assert.equal(result?.state, 'ready', `Hosted Mac answer did not finish: ${result?.state} ${result?.detail}`)
  assert.ok(result.detail?.trim(), 'The hosted result has no answer')
  const measured = await state()
  assert.ok(measured.person.providerUsage?.actual > 0, 'The Mac call was not metered')
  assert.equal(measured.sections.find((section) => section.id === actor)?.connection?.owner, actor)
  await page.screenshot({ path: 'docs/evidence/hosted-mac-model-phone.png' })

  await page.getByRole('button', { name: 'Options', exact: true }).click()
  await page.getByRole('button', { name: 'Signed-in devices' }).click()
  await page.getByText('Hosted model trial Mac', { exact: false }).first().waitFor()
  await page.getByRole('button', { name: 'Disconnect device' }).click()
  await page.getByRole('button', { name: 'Verify and disconnect' }).click()
  await page.getByText('Disconnected', { exact: true }).waitFor()
  const time = String(Date.now()), nonce = randomBytes(32).toString('base64url')
  const digest = createHash('sha256').update('').digest('hex')
  const signature = sign('sha256', Buffer.from(
    `JM-device-v1\n${home}\nPOST\n/device/pulse\n${time}\n${nonce}\n${digest}`,
  ), pair.privateKey).toString('base64url')
  assert.equal((await fetch(home + '/device/pulse', { method: 'POST', headers: {
    'X-JM-Device': device, 'X-JM-Time': time, 'X-JM-Nonce': nonce,
    'X-JM-Signature': signature,
  } })).status, 401, 'Revoked Mac key still reaches the pilot')
  console.log(JSON.stringify({ origin: home, model, job, measuredTokens: measured.person.providerUsage.actual,
    checks: ['passkey device', 'native Mac claim', 'phone chat', 'metering', 'revocation'] }))
} finally {
  writeFileSync(marker, '')
  if (mac && mac.exitCode === null) {
    await Promise.race([new Promise((done) => mac.once('exit', done)), pause(5000)])
    if (mac.exitCode === null) mac.kill()
  }
  await browser.close()
  rmSync(temporary, { recursive: true, force: true })
}
