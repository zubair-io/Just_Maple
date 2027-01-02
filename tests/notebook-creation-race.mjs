import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'

const socket = createServer()
await new Promise((done) => socket.listen(0, '127.0.0.1', done))
const port = socket.address().port
await new Promise((done) => socket.close(done))
const origin = `http://localhost:${port}`
const home = mkdtempSync(tmpdir() + '/jm-book-race-')
const app = spawn('bun', ['src/server/main.ts'], {
  env: { ...process.env, JM_DATA: home, JM_ORIGIN: origin, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let browser
try {
  let ready = false
  for (let attempt = 0; attempt < 80; attempt++) {
    if (app.exitCode !== null) throw Error('App exited before trial')
    try { ready = (await fetch(origin)).ok } catch {}
    if (ready) break
    await new Promise((done) => setTimeout(done, 100))
  }
  assert.ok(ready, 'App did not start')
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
  await page.getByLabel('Your name').fill('Race writer')
  await page.getByRole('button', { name: 'Create account with passkey' }).click()
  await page.getByRole('button', { name: 'Continue without a model' }).click()
  await page.getByRole('button', { name: 'New space', exact: true }).click()
  await page.getByLabel('Space name').fill('Race space')
  await page.getByRole('button', { name: 'Create space', exact: true }).click()

  let release
  const held = new Promise((done) => { release = done })
  let captured
  await page.route('**/notebooks', async (route) => {
    if (route.request().postDataJSON()?.action !== 'list' || captured) return route.continue()
    const response = await route.fetch()
    captured = true
    await held
    await route.fulfill({ response })
  })
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByLabel('New notebook').fill('New book')
  const created = page.waitForResponse((response) => response.url().endsWith('/notebooks') &&
    response.request().postDataJSON()?.action === 'create')
  await page.getByRole('button', { name: 'Create notebook' }).click()
  assert.equal((await created).status(), 200)
  await page.getByRole('button', { name: 'New page' }).waitFor()
  assert.equal(captured, true, 'The pre-creation list was captured')
  release()
  await page.waitForTimeout(150)
  await page.getByRole('button', { name: 'New page' }).click()
  await page.getByLabel('Page title').fill('Saved after stale list')
  await page.getByRole('textbox', { name: 'Notebook page body' }).fill('The draft is retained')
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByRole('status', { name: 'Saved revision 1 of 1' }).waitFor()
  console.log('A delayed pre-creation list cannot clear a new book or silently drop its first save')
} finally {
  await browser?.close()
  if (app.exitCode === null) {
    app.kill()
    await new Promise((done) => app.once('exit', done))
  }
  rmSync(home, { recursive: true, force: true })
}
