import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'

const port = async () => {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const value = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return value
}
const appPort = await port()
const home = mkdtempSync(tmpdir() + '/jm-share-journey-')
const provider = createServer((request, response) => {
  response.writeHead(request.url === '/v1/models' ? 200 : 404, { 'content-type': 'application/json' })
    .end(JSON.stringify({ data: [{ id: 'test-model' }] }))
})
await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve))
const endpoint = `http://127.0.0.1:${provider.address().port}/v1`
const origin = `http://localhost:${appPort}`
const app = spawn('bun', ['src/server/main.ts'], {
  env: { ...process.env, JM_DATA: home, JM_ORIGIN: origin, PORT: String(appPort) },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stderr = ''
app.stderr.on('data', (bytes) => { stderr += bytes.toString().slice(0, 500) })
let browser
try {
  let ready = false
  for (let attempt = 0; attempt < 80; attempt++) {
    if (app.exitCode !== null) throw Error('App exited: ' + stderr)
    try { ready = (await fetch(origin)).ok } catch {}
    if (ready) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(ready, 'App did not start: ' + stderr)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(10000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  await page.goto(origin)
  await page.getByLabel('Your name').fill('Zubair')
  await page.getByRole('button', { name: 'Create account with passkey' }).click()
  await page.getByRole('button', { name: 'Continue without a model' }).click()
  await page.getByRole('button', { name: 'Options', exact: true }).click()
  await page.getByText('Models', { exact: true }).first().click()
  await page.getByLabel('OpenAI-compatible base URL').fill(endpoint)
  await page.getByLabel('API key').fill('disposable-key')
  await page.getByRole('button', { name: 'Test and connect' }).click()
  await page.getByText('Connected to ' + endpoint).waitFor()

  for (const name of ['First', 'Second']) {
    await page.getByRole('button', { name: 'All spaces', exact: true }).first().click()
    await page.getByRole('button', { name: 'New space', exact: true }).first().click()
    await page.getByLabel('Space name').fill(name)
    await page.getByRole('button', { name: 'Create space', exact: true }).click()
    await page.getByRole('button', { name: 'Connect a model' }).click()
    await page.getByRole('button', { name: endpoint }).click()
    await page.getByRole('region', { name: 'Review provider sharing' }).getByText('Your account pays for these calls.').waitFor()
    if (name === 'First' && process.env.JM_SHARE_REVIEW_SCREENSHOT) {
      mkdirSync(dirname(process.env.JM_SHARE_REVIEW_SCREENSHOT), { recursive: true })
      await page.screenshot({ path: process.env.JM_SHARE_REVIEW_SCREENSHOT })
    }
    if (name === 'First') {
      await page.setViewportSize({ width: 393, height: 852 })
      if (process.env.JM_SHARE_PHONE_SCREENSHOT) {
        mkdirSync(dirname(process.env.JM_SHARE_PHONE_SCREENSHOT), { recursive: true })
        await page.screenshot({ path: process.env.JM_SHARE_PHONE_SCREENSHOT })
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await page.setViewportSize({ width: 1280, height: 800 })
    }
    await page.getByRole('button', { name: 'Share with ' + name }).click()
    await page.getByText('Connection shared by Zubair').waitFor()
    assert.equal(await page.getByLabel('API key').count(), 0)
    await page.getByLabel('Daily token limit').fill('100000')
    await page.getByRole('button', { name: 'Set limit' }).click()
    await page.getByRole('button', { name: 'test-model' }).click()
    await page.getByText('Connected provider · test-model').waitFor()
    if (name === 'First') {
      await page.getByRole('button', { name: 'Conversation', exact: true }).click()
      await page.getByRole('button', { name: /Provider change: Zubair shared a model connection/ }).waitFor()
      await page.reload()
      await page.getByRole('button', { name: /^First/ }).click()
      await page.getByRole('button', { name: /Provider change: Zubair shared a model connection/ }).waitFor()
      if (process.env.JM_SHARE_ACTIVITY_SCREENSHOT) {
        mkdirSync(dirname(process.env.JM_SHARE_ACTIVITY_SCREENSHOT), { recursive: true })
        await page.waitForTimeout(300)
        await page.screenshot({ path: process.env.JM_SHARE_ACTIVITY_SCREENSHOT })
      }
    }
  }
  if (process.env.JM_SHARE_SCREENSHOT) {
    mkdirSync(dirname(process.env.JM_SHARE_SCREENSHOT), { recursive: true })
    await page.evaluate(() => document.querySelectorAll('*').forEach((element) => { element.scrollTop = 0 }))
    await page.screenshot({ path: process.env.JM_SHARE_SCREENSHOT })
  }
  console.log('One account provider connected once, then configured in two Spaces without another key entry.')
} finally {
  await browser?.close()
  app.kill('SIGTERM')
  await new Promise((resolve) => app.once('exit', resolve))
  await new Promise((resolve) => provider.close(resolve))
  rmSync(home, { recursive: true, force: true })
}
