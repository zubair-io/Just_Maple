import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'

const socket = createServer()
await new Promise((done) => socket.listen(0, '127.0.0.1', done))
const port = socket.address().port
await new Promise((done) => socket.close(done))
const home = mkdtempSync(tmpdir() + '/jm-coding-')
const origin = `http://localhost:${port}`
const app = spawn('bun', ['src/server/main.ts'], {
  env: { ...process.env, JM_DATA: home, JM_ORIGIN: origin, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let error = ''
app.stderr.on('data', (bytes) => { error += bytes.toString().slice(0, 500) })
let browser
try {
  let ready = false
  for (let attempt = 0; attempt < 80; attempt++) {
    if (app.exitCode !== null) throw Error('App exited: ' + error)
    try { ready = (await fetch(origin)).ok } catch { /* Listener is starting. */ }
    if (ready) break
    await new Promise((done) => setTimeout(done, 100))
  }
  assert.ok(ready, 'App did not start: ' + error)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } })
  page.setDefaultTimeout(10000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  await page.goto(origin)
  await page.getByLabel('Your name').fill('Coding owner')
  await page.getByRole('button', { name: 'Create account with passkey' }).click()
  await page.getByRole('button', { name: 'Continue without a model' }).click()
  await page.getByRole('button', { name: 'New space', exact: true }).click()
  await page.getByLabel('Space name').fill('Code team')
  await page.getByRole('button', { name: 'Create space', exact: true }).click()
  const space = await page.evaluate(async () => {
    const response = await fetch('/state', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{}' })
    const state = await response.json()
    return state.sections.find((item) => item.name === 'Code team').id
  })

  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  const agent = { home: origin, callback: 'app.justmaple.blackmaple.preview:/device',
    state: randomBytes(32).toString('base64url'), publicKey, label: 'Trial Mac' }
  await page.goto('about:blank')
  await page.goto(origin + '/#agent=' + Buffer.from(JSON.stringify(agent)).toString('base64url'))
  const finish = page.waitForResponse((r) => r.url() === origin + '/auth/finish')
  await page.getByRole('button', { name: 'Verify and connect Mac' }).click()
  const { device } = await (await finish).json()
  assert.match(device, /^[a-f0-9-]{36}$/)

  const signed = (path, body) => {
    const time = String(Date.now())
    const nonce = randomBytes(32).toString('base64url')
    const digest = createHash('sha256').update(body).digest('hex')
    const signature = sign('sha256', Buffer.from(
      `JM-device-v1\n${origin}\nPOST\n${path}\n${time}\n${nonce}\n${digest}`,
    ), keys.privateKey).toString('base64url')
    return { 'X-JM-Device': device, 'X-JM-Time': time,
      'X-JM-Nonce': nonce, 'X-JM-Signature': signature }
  }
  const offer = (body) => fetch(origin + '/device/code-source', {
    method: 'POST', body, headers: signed('/device/code-source', body),
  })
  const devicePost = async (path, payload) => {
    const body = payload == null ? '' : JSON.stringify(payload)
    const response = await fetch(origin + path, { method: 'POST',
      body: body || undefined, headers: signed(path, body) })
    if (!response.ok) throw Error(`${path}: ${response.status} ${await response.text()}`)
    return response.json()
  }
  const appPost = (path, payload) => page.evaluate(async ({ path, payload }) => {
    const response = await fetch(path, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    return { status: response.status, body: await response.json() }
  }, { path, payload })
  const root = '/Users/trial/Projects/Maple'
  const payload = (epoch, key) => JSON.stringify({ space, epoch, key,
    root, repository: 'zubair-io/Maple' })
  assert.equal((await offer(payload(1, crypto.randomUUID()))).status, 403)

  await page.goto(origin)
  await page.getByRole('button', { name: 'Code team' }).first().click()
  await page.getByRole('button', { name: 'Space options' }).click()
  await page.getByRole('button', { name: 'Allow coding in this Space' }).click()
  await page.getByRole('button', { name: 'Turn off coding' }).waitFor()
  const key = crypto.randomUUID()
  const body = payload(2, key)
  const response = await offer(body)
  assert.equal(response.status, 200)
  const source = await response.json()
  assert.match(source.id, /^[a-f0-9-]{36}$/)
  assert.deepEqual(await (await offer(body)).json(), source, 'retry has one receipt')
  await page.reload()
  await page.getByRole('button', { name: 'Code team' }).first().click()
  await page.getByRole('button', { name: 'Space options' }).click()
  await page.getByText('Coding in this Space').waitFor()
  await page.getByText('zubair-io/Maple').waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes(root), 'private Mac path stays out of shared UI')
  const state = await page.evaluate(async () => (await fetch('/state', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: '{}' })).json())
  const epoch = state.sections.find((item) => item.id === space).epoch
  const browserDevice = state.devices.find((item) => item.current).handle
  const requested = await appPost('/coding/jobs', { action: 'request', scope: space,
    epoch, source: source.id, brief: 'Check one isolated edit', device: browserDevice,
    key: crypto.randomUUID() })
  assert.equal(requested.status, 200)
  const job = requested.body.id
  assert.equal((await appPost('/coding/jobs', { action: 'authorize', scope: space,
    job, device: browserDevice })).status, 200)
  const claim = (await devicePost('/device/code-next', null)).request
  assert.equal(claim.id, job)
  const base = 'a'.repeat(40)
  await devicePost('/device/code-receipt', { id: job, generation: claim.generation,
    lease: claim.lease, outcome: 'prepared',
    detail: `Isolated Git worktree prepared at source HEAD ${base}. Verification is pending.` })
  const queue = async (command, input) => {
    const result = await appPost('/coding/tools', { action: 'queue', scope: space,
      job, device: browserDevice, key: crypto.randomUUID(), command, input })
    assert.equal(result.status, 200)
    return result.body.id
  }
  const edit = await queue('replace', { path: 'README.md', old: 'before', replacement: 'after' })
  const editClaim = (await devicePost('/device/code-tool-next', null)).request
  assert.equal(editClaim.id, edit)
  await devicePost('/device/code-tool-receipt', { id: edit, generation: editClaim.generation,
    lease: editClaim.lease, outcome: 'success', detail: '{"sha256":"trial"}' })
  const firstCheck = await queue('verify', {})
  const firstClaim = (await devicePost('/device/code-tool-next', null)).request
  assert.equal(firstClaim.id, firstCheck)
  await devicePost('/device/code-tool-receipt', { id: firstCheck,
    generation: firstClaim.generation, lease: firstClaim.lease,
    outcome: 'blocked', detail: '{"check":"failed","reason":"Whitespace error"}' })
  await page.reload()
  await page.getByRole('button', { name: 'Code team' }).first().click()
  await page.getByRole('button', { name: 'Space options' }).click()
  await page.getByText('Check blocked · changes need another pass').waitFor()
  const secondCheck = await queue('verify', {})
  const secondClaim = (await devicePost('/device/code-tool-next', null)).request
  assert.equal(secondClaim.id, secondCheck)
  await devicePost('/device/code-tool-receipt', { id: secondCheck,
    generation: secondClaim.generation, lease: secondClaim.lease, outcome: 'success',
    detail: JSON.stringify({ base, check: 'passed', files: ['README.md'],
      diff_sha256: 'b'.repeat(64), excerpt: 'diff --git a/README.md b/README.md' }) })
  await page.reload()
  await page.getByRole('button', { name: 'Code team' }).first().click()
  await page.getByRole('button', { name: 'Space options' }).click()
  await page.getByText('Git diff check passed · tests pending').waitFor()
  const testRun = await queue('test', {})
  const testClaim = (await devicePost('/device/code-tool-next', null)).request
  assert.equal(testClaim.id, testRun)
  await devicePost('/device/code-tool-receipt', { id: testRun,
    generation: testClaim.generation, lease: testClaim.lease, outcome: 'success',
    detail: JSON.stringify({ base, runner: 'bun test', check: 'passed', exit: 0,
      diff_sha256: 'b'.repeat(64), output: '1 pass\n0 fail' }) })
  await page.reload()
  await page.getByRole('button', { name: 'Code team' }).first().click()
  await page.getByRole('button', { name: 'Space options' }).click()
  await page.getByText('Git diff and Bun tests passed · review needed').waitFor()
  await page.getByRole('button', { name: 'Review checks' }).click()
  await page.getByText('Diff fingerprint ' + 'b'.repeat(12) + '…').waitFor()
  await page.getByText('Changed: README.md').waitFor()
  await page.getByText('bun test passed · exit 0').waitFor()
  await page.getByText('1 pass').waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes(root), 'Mac path stays private')
  if (process.env.JM_CODING_SCREENSHOT)
    await page.screenshot({ path: process.env.JM_CODING_SCREENSHOT })
  await page.getByRole('button', { name: 'Remove' }).click()
  await page.getByText('No repositories have been offered').waitFor()
  await page.getByRole('button', { name: 'Turn off coding' }).click()
  await page.getByRole('button', { name: 'Allow coding in this Space' }).waitFor()
  assert.equal((await offer(payload(3, crypto.randomUUID()))).status, 403)
  console.log('Owner grant, signed Mac offer, blocked and passed diff and Bun checks, private path and revocation passed')
} finally {
  await browser?.close()
  app.kill('SIGTERM')
  await Promise.race([new Promise((resolve) => app.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 5000))])
  if (app.exitCode === null) app.kill()
  rmSync(home, { recursive: true, force: true })
}
