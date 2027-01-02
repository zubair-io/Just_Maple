import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'

assert.equal(process.platform, 'darwin', 'The coding device runs on a Mac')
const home = process.env.JM_TEST_ORIGIN
const address = home && new URL(home)
assert.ok(address && (address.protocol === 'https:' ||
  (address.protocol === 'http:' && address.hostname === 'localhost')),
  'Set JM_TEST_ORIGIN to the hosted HTTPS origin or a disposable localhost server')
const realSource = process.env.JM_TEST_REAL_SOURCE
const publish = !!realSource
assert.equal(process.env.JM_TEST_AUTOCODE, '1',
  'The current coding workflow is autonomous; set JM_TEST_AUTOCODE=1')
assert.equal(process.env.JM_TEST_WRITE,
  publish ? 'create-public-pr' : 'create-coding-job',
  `Set JM_TEST_WRITE=${publish ? 'create-public-pr' : 'create-coding-job'} for this trial`)
if (publish) {
  assert.equal(process.env.JM_TEST_REAL_REPOSITORY, 'zubair-io/Just_Maple',
    'Public PR trial is scoped to the Just_Maple repository')
}

const root = resolve(import.meta.dirname, '../..')
const temporary = mkdtempSync(join(tmpdir(), 'jm-hosted-code-'))
const source = publish ? realpathSync(realSource) : join(temporary, 'source')
const app = join(temporary, 'HostedCodingTrial.app')
const executable = join(app, 'Contents', 'MacOS', 'hosted-coding-trial')
const bundle = 'app.justmaple.hostedcodingtrial.' + randomBytes(8).toString('hex')
const identityFile = join(temporary, 'device.json')
const marker = join(temporary, 'done')
const repository = publish ? process.env.JM_TEST_REAL_REPOSITORY : 'example/JustMapleFixture'
const autoCode = true
const model = 'muse-glimmer-1.5:30b-nvfp4'
const old = 'Before.\n', replacement = 'After.\n'
const git = (...args) => {
  const result = spawnSync('/usr/bin/git', ['-C', source, ...args], { encoding: 'utf8',
    env: { HOME: temporary, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } })
  assert.equal(result.status, 0, result.stderr || `Git ${args[0]} failed`)
  return result.stdout.trim()
}
if (!publish) {
  mkdirSync(source)
  git('init', '-q')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(source, 'README.md'), old)
  writeFileSync(join(source, 'README.test.ts'),
    `import { test, expect } from 'bun:test'\nimport { readFileSync } from 'node:fs'\n` +
    `test('isolated edit', () => expect(readFileSync('README.md', 'utf8')).toBe(${JSON.stringify(replacement)}))\n`)
  mkdirSync(join(source, 'src'))
  writeFileSync(join(source, 'src', 'view.ts'), 'export const ready = true\n')
  writeFileSync(join(source, '.env.local'), 'synthetic protected fixture\n')
  git('add', 'README.md', 'README.test.ts', 'src/view.ts', '.env.local')
  git('commit', '-q', '-m', 'Synthetic fixture')
  git('remote', 'add', 'origin', `https://github.com/${repository}.git`)
} else {
  assert.equal(git('status', '--porcelain'), '', 'The selected real source must be clean')
  assert.match(git('config', '--get', 'remote.origin.url'),
    /^git@github\.com:zubair-io\/Just_Maple\.git$/)
}
const canonical = realpathSync(source)
const base = git('rev-parse', 'HEAD')
mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
writeFileSync(join(app, 'Contents', 'Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundleExecutable</key><string>hosted-coding-trial</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`)
const compile = spawnSync('swiftc', ['-DDEBUG', '-o', executable,
  join(root, 'src/apple/JustMaple/MacAgentDevice.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSource.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSandbox.swift'),
  join(root, 'src/apple/JustMaple/MacCodeSearch.swift'),
  join(root, 'src/apple/JustMaple/MacCodeDependencies.swift'),
  join(root, 'src/apple/JustMaple/MacCodePublisher.swift'),
  join(root, 'src/apple/JustMaple/NativeExchange.swift'),
  join(root, 'tests/macos/hosted-coding-trial.swift')], { encoding: 'utf8' })
assert.equal(compile.status, 0, compile.stderr || 'Native coding device did not compile')
const checked = spawnSync(executable, ['--bundle-check'], { encoding: 'utf8' })
assert.equal(checked.status, 0, checked.stderr || 'Test app bundle was not recognized')
assert.equal(checked.stdout.trim(), bundle, 'The trial must not use the installed app’s Keychain service')

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 393, height: 852 } })
page.setDefaultTimeout(15000)
const cdp = await page.context().newCDPSession(page)
await cdp.send('WebAuthn.enable')
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
  protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
  hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
} })
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const post = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: response.status, value: await response.json() }
}, { path, body })
const accepted = async (path, body) => {
  const result = await post(path, body)
  assert.equal(result.status, 200, `${path}: ${JSON.stringify(result.value)}`)
  return result.value
}
let mac, job, generation, device, sourceID, browserDevice, space, finished = false,
  macError = ''
try {
  await page.goto(home)
  await page.getByLabel('Your name').fill('Coding trial ' + randomBytes(4).toString('hex'))
  await page.getByRole('button', { name: 'Create account with passkey' }).click()
  await page.getByRole('button', { name: 'Continue without a model' }).click()
  await page.getByRole('button', { name: 'New space', exact: true }).click()
  const spaceName = 'Coding trial ' + randomBytes(4).toString('hex')
  await page.getByLabel('Space name').fill(spaceName)
  await page.getByRole('button', { name: 'Create space', exact: true }).click()
  let state
  for (let attempt = 0; attempt < 40; attempt++) {
    state = await accepted('/state', {})
    space = state.sections.find((entry) => entry.name === spaceName)
    if (space) break
    await pause(250)
  }
  assert.ok(space, 'Synthetic Space was not created')
  browserDevice = state.devices.find((entry) => entry.current)?.handle
  assert.ok(browserDevice, 'The passkey session has no current device')
  await accepted('/coding/grant', { scope: space.id, epoch: space.epoch,
    device: browserDevice, enabled: true })
  let epoch = space.epoch + 1

  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  const agent = { home, callback: 'app.justmaple.blackmaple.preview:/device',
    state: randomBytes(32).toString('base64url'), publicKey, label: 'Coding trial Mac' }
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
  mac = spawn(executable, [home, identityFile, marker, canonical, repository, space.id, String(epoch)],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
      JM_TEST_AUTOCODE: autoCode ? '1' : '0' } })
  mac.stderr.on('data', (bytes) => { macError += bytes.toString().slice(0, 1200) })
  await page.goto('about:blank')
  await page.goto(home)
  if (autoCode) {
    const person = state.person.id
    let connected = false
    for (let attempt = 0; attempt < 40 && !connected; attempt++) {
      const result = await post('/provider/device', { scope: person,
        device, key: crypto.randomUUID() })
      if (result.status === 200) connected = true
      else await pause(500)
    }
    assert.ok(connected, 'Mac local model did not connect')
    await accepted('/provider/share', { scope: space.id, connection: person,
      key: crypto.randomUUID() })
    await accepted('/command', { action: 'allowance', scope: space.id,
      key: crypto.randomUUID(), limit: 2_000_000 })
    await accepted('/command', { action: 'model', scope: space.id,
      key: crypto.randomUUID(), model })
    state = await accepted('/state', {})
    epoch = state.sections.find((entry) => entry.id === space.id).epoch
    writeFileSync(marker + '.offer', String(epoch))
  }
  let offers = []
  for (let attempt = 0; attempt < 80; attempt++) {
    if (mac.exitCode !== null) throw Error('Native Mac stopped while offering: ' + macError)
    const result = await accepted('/coding/sources', { action: 'list', scope: space.id, epoch })
    offers = result.filter((entry) => entry.repository === repository)
    if (offers.length) break
    await pause(500)
  }
  assert.equal(offers.length, 1, 'The native Mac did not offer its synthetic repository: ' + macError)
  sourceID = offers[0].id
  const requested = await accepted('/coding/jobs', { action: 'request', scope: space.id,
    epoch, source: sourceID, brief: publish ?
      'Fix zubair-io/Just_Maple issue #209. The inert starter.text plugin counts characters as Unicode code points but limits text by UTF-16 code units. Make the limit use the same character count and add boundary tests for 4,000 and 4,001 emoji. Run the app Bun tests. Leave the starter inert.' :
      'Change README from Before to After and run its Bun test.',
    device: browserDevice, key: crypto.randomUUID() })
  job = requested.id
  assert.match(job, /^[a-f0-9-]{36}$/)
  await accepted('/coding/jobs', { action: 'authorize', scope: space.id,
    job, device: browserDevice })
  let current
  for (let attempt = 0; attempt < 180; attempt++) {
    if (mac.exitCode !== null) throw Error('Native Mac stopped while preparing: ' + macError)
    const jobs = await accepted('/coding/jobs', { action: 'list', scope: space.id })
    current = jobs.find((entry) => entry.id === job)
    if (current?.state === 'verifying' || current?.state === 'waiting_device') break
    await pause(500)
  }
  assert.equal(current?.state, 'verifying', 'Mac did not prepare the worktree: ' + macError)
  generation = current.generation
  let testEvidence, diffEvidence
  for (let attempt = 0; attempt < 1200; attempt++) {
    if (mac.exitCode !== null) throw Error('Native Mac stopped during autonomous coding: ' + macError)
    const jobs = await accepted('/coding/jobs', { action: 'list', scope: space.id })
    current = jobs.find((entry) => entry.id === job)
    if (current?.state === 'blocked' || current?.state === 'stopped')
      throw Error('Coding loop stopped: ' + JSON.stringify(current))
    if (current?.state === 'ready_for_review') break
    await pause(500)
  }
  assert.equal(current?.state, 'ready_for_review', 'Coding loop did not finish with Mac evidence')
  const proof = await accepted('/coding/jobs', { action: 'evidence', scope: space.id, job })
  testEvidence = proof.tests.evidence
  diffEvidence = proof.verification.evidence
  assert.equal(testEvidence.check, 'passed')
  assert.equal(testEvidence.exit, 0)
  assert.equal(testEvidence.base, base)
  assert.equal(diffEvidence.base, base)
  assert.equal(testEvidence.diff_sha256, diffEvidence.diff_sha256)
  if (!publish) {
    assert.deepEqual(diffEvidence.files, ['README.md'])
    assert.equal(readFileSync(join(source, 'README.md'), 'utf8'), old,
      'The original repository was changed')
  }
  assert.equal(git('status', '--porcelain'), '', 'The original repository became dirty')

  await page.getByRole('button', { name: spaceName }).first().click()
  await page.getByRole('button', { name: 'Space options' }).click()
  if (!publish) await page.getByText(autoCode ?
    'Mac checks passed · review changes before a PR' :
    'Git diff and Bun tests passed · review needed').waitFor()
  await page.getByRole('button', { name: 'Review checks' }).click()
  await page.getByText(`${testEvidence.runner} passed · exit 0`).waitFor()
  await page.screenshot({ path: 'docs/evidence/hosted-coding-phone.png' })
  await page.getByText(`${testEvidence.runner} passed · exit 0`).scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'docs/evidence/hosted-coding-test-phone.png' })

  if (publish) {
    let publication
    for (let attempt = 0; attempt < 1200; attempt++) {
      const result = await post('/coding/publication', { action: 'status', job })
      if (result.status === 200) publication = result.value
      if (publication?.state === 'review_passed') break
      if (publication?.state === 'blocked' || publication?.state === 'stopped')
        throw Error('Independent review blocked: ' + JSON.stringify(publication))
      if (publication?.state === 'changes_requested') {
        const jobs = await accepted('/coding/jobs', { action: 'list', scope: space.id })
        const latest = jobs.find((entry) => entry.id === job)
        if (latest?.state === 'blocked' || latest?.state === 'stopped')
          throw Error('Review correction blocked: ' + JSON.stringify(latest))
      }
      await pause(500)
    }
    assert.equal(publication?.state, 'review_passed', 'Independent review did not pass')
    const finalProof = await accepted('/coding/jobs', { action: 'evidence',
      scope: space.id, job })
    testEvidence = finalProof.tests.evidence
    diffEvidence = finalProof.verification.evidence
    assert.equal(testEvidence.check, 'passed')
    assert.equal(testEvidence.diff_sha256, diffEvidence.diff_sha256)
    assert.equal(publication.snapshot.diff_sha256, diffEvidence.diff_sha256)
    assert.ok(diffEvidence.files.includes('plugins/sdk/template/plugin.ts'),
      'The reviewed diff did not fix the starter')
    assert.ok(diffEvidence.files.some((path) => path.startsWith('tests/app/')),
      'The reviewed diff did not add app tests')
    await accepted('/coding/publication', { action: 'approve', job,
      digest: publication.digest, base: 'main',
      title: 'fix(plugins): count Unicode characters consistently (#209)',
      device: browserDevice })
    for (let attempt = 0; attempt < 600; attempt++) {
      publication = await accepted('/coding/publication', { action: 'status', job })
      if (publication.state === 'published') break
      if (publication.state === 'blocked' || publication.state === 'stopped')
        throw Error('PR publication blocked: ' + JSON.stringify(publication))
      await pause(500)
    }
    assert.equal(publication?.state, 'published', 'The Mac did not publish the PR')
    assert.match(publication.receipt?.url || '',
      /^https:\/\/github\.com\/zubair-io\/Just_Maple\/pull\/\d+$/)
    console.log(JSON.stringify({ job, pr: publication.receipt.url,
      review: publication.review, diff: diffEvidence.diff_sha256 }))
  }
  await accepted('/coding/sources', { action: 'revoke', source: sourceID })
  const denied = await post('/coding/tools', { action: 'queue', scope: space.id,
    job, device: browserDevice, key: crypto.randomUUID(), command: 'read',
    input: { path: 'README.md' } })
  assert.notEqual(denied.status, 200, 'Revoked repository still accepts work')
  await page.getByRole('button', { name: 'Options', exact: true }).click()
  await page.getByRole('button', { name: 'Signed-in devices' }).click()
  await page.getByText('Coding trial Mac', { exact: false }).first().waitFor()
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
  console.log(JSON.stringify({ origin: home, job, repository, base,
    diff: diffEvidence.diff_sha256, checks: ['native offer', 'isolated prepare',
      'tracked file discovery', 'read', 'replace', 'bun test', 'diff check', 'source unchanged',
      'phone evidence', 'source revocation', 'device revocation'] }))
  finished = true
} finally {
  if (!finished && sourceID) {
    try {
      const revoked = await post('/coding/sources', { action: 'revoke', source: sourceID })
      if (revoked.status !== 200) console.error('Trial source revoke failed:', revoked.status)
    } catch (error) { console.error('Trial source revoke failed:', error.message) }
  }
  if (!finished && job && space && browserDevice) {
    try {
      const stopped = await post('/coding/jobs', { action: 'stop', scope: space.id,
        job, device: browserDevice })
      if (stopped.status !== 200) console.error('Trial job stop failed:', stopped.status)
    } catch (error) { console.error('Trial job stop failed:', error.message) }
  }
  writeFileSync(marker, '')
  if (mac && mac.exitCode === null) {
    await Promise.race([new Promise((done) => mac.once('exit', done)), pause(5000)])
    if (mac.exitCode === null) mac.kill()
  }
  await browser.close()
  if (job && generation) rmSync(join(homedir(), 'Library', 'Application Support',
    'JustMaple', 'Coding', `${job.toLowerCase()}-${generation}`), { recursive: true, force: true })
  rmSync(temporary, { recursive: true, force: true })
}
