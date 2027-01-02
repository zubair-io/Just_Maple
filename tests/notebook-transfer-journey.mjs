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
const home = mkdtempSync(tmpdir() + '/jm-notebook-transfer-')
const origin = `http://localhost:${port}`
process.env.JM_DATA = home
process.env.JM_ORIGIN = origin
const startApp = () => spawn('bun', ['src/server/main.ts'], {
  env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
})
let app = startApp()
let browser
try {
  let ready = false
  for (let attempt = 0; attempt < 80; attempt++) {
    if (app.exitCode !== null) throw Error('App exited before browser trial')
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
  await page.getByLabel('Your name').fill('Pilot owner')
  await page.getByRole('button', { name: 'Create account with passkey' }).click()
  await page.getByRole('button', { name: 'Continue without a model' }).click()
  const state = await page.evaluate(async () => (await fetch('/state', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).json())
  const actor = state.person.id
  if (app.exitCode === null) {
    app.kill()
    await new Promise((done) => app.once('exit', done))
  }
  const { access, id, one, run } = await import('../src/server/store.ts')
  const { command } = await import('../src/server/api.ts')
  const { createNotebook, savePage } = await import('../src/server/notebooks.ts')
  const { notebookInput } = await import('../src/server/notebook-input.ts')
  const { verifyFindings } = await import('../src/server/work.ts')
  const act = (scope, action, data = {}) => command(actor, { key: id(), scope, action, ...data })
  const source = act(actor, 'create', { name: 'Pilot plans' }).id
  const target = act(actor, 'create', { name: 'Shared launch' }).id
  run("UPDATE spaces SET model='script' WHERE id=?", source)
  const epoch = access(actor, source).epoch
  const book = createNotebook(actor, source, epoch, 'Requirements', id())
  const saved = savePage(actor, source, epoch, book.id, null, 0, 'Launch', {
    schema: 1, doc: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Invite a second writer' }] },
    ] },
  }, id())
  const job = act(actor, 'ask', { text:
    'Review Notebook pages in Pilot plans. Put the findings into a Notebook page in Shared launch.' }).job
  const findings = verifyFindings({ findings: [
    { quote: 'second writer', item: 'Verify removal stops a writer from reading' },
    { quote: 'second writer', item: 'Unapproved private check' },
  ] }, [notebookInput(actor, source, epoch, { id: saved.id, head: saved.version })])
  run("UPDATE jobs SET findings=?,state='waiting' WHERE id=?", JSON.stringify(findings), job)
  app = startApp()
  let resumed = false
  for (let attempt = 0; attempt < 80; attempt++) {
    if (app.exitCode !== null) throw Error('App exited during restart')
    try { resumed = (await fetch(origin)).ok } catch {}
    if (resumed) break
    await new Promise((done) => setTimeout(done, 100))
  }
  assert.ok(resumed, 'App did not restart')
  await page.reload()
  await page.locator('.stn').filter({ hasText: 'Pilot owner’s Space' }).first().click()
  try { await page.getByText('Verify removal stops a writer from reading').waitFor() }
  catch (error) {
    console.error('Transfer page:', (await page.locator('body').innerText()).slice(0, 2400))
    throw error
  }
  await page.getByText('Verify removal stops a writer from reading').locator('..').locator('input').check()
  await page.getByRole('button', { name: 'Share selected with Shared launch' }).click()
  await page.getByText('approved items saved').first().waitFor()
  const result = one('SELECT state,doc FROM jobs WHERE id=?', job)
  assert.equal(result.state, 'verified')
  await page.getByRole('button', { name: 'Nav' }).click()
  await page.locator('.stn').filter({ hasText: 'Shared launch' }).first().click()
  await page.getByRole('button', { name: 'Options' }).click()
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: /Review findings/ }).click()
  await page.getByRole('button', { name: /Acceptance checklist/ }).click()
  await page.getByText('Verified transfer').waitFor()
  assert.ok((await page.locator('body').innerText()).includes('Verify removal stops a writer from reading'))
  assert.ok(!(await page.locator('body').innerText()).includes('Unapproved private check'))
  await page.screenshot({ path: 'docs/evidence/notebook-transfer-phone.png' })
  console.log('Notebook transfer approval, verified page and phone layout passed')
} finally {
  await browser?.close()
  if (app.exitCode === null) {
    app.kill()
    await new Promise((done) => app.once('exit', done))
  }
  rmSync(home, { recursive: true, force: true })
}
