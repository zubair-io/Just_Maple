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
const home = mkdtempSync(tmpdir() + '/jm-notebook-journey-')
const origin = `http://localhost:${port}`
const app = spawn('bun', ['src/server/main.ts'], {
  env: { ...process.env, JM_DATA: home, JM_ORIGIN: origin, PORT: String(port) },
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
    await new Promise((done) => setTimeout(done, 100))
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
  await page.getByLabel('Your name').fill('Writer')
  await page.getByRole('button', { name: 'Create account with passkey' }).click()
  await page.getByRole('button', { name: 'Continue without a model' }).click()
  await page.getByRole('button', { name: 'New space', exact: true }).click()
  await page.getByLabel('Space name').fill('Shared writing')
  await page.getByRole('button', { name: 'Create space', exact: true }).click()
  await page.getByRole('button', { name: 'Notebooks', exact: true }).click()
  await page.getByLabel('New notebook').fill('Plans')
  await page.getByRole('button', { name: 'Create notebook' }).click()
  await page.getByRole('button', { name: 'New page' }).click()
  await page.getByLabel('Page title').fill('First page')
  await page.getByRole('textbox', { name: 'Notebook page body' }).fill('A shared idea')
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByText('Revision 1').first().waitFor()
  await page.getByRole('button', { name: 'Close page' }).click()
  if (process.env.JM_NOTEBOOK_BOOK_SCREENSHOT) {
    await page.setViewportSize({ width: 393, height: 852 })
    if (process.env.JM_NOTEBOOK_DARK) await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: process.env.JM_NOTEBOOK_BOOK_SCREENSHOT })
    await page.setViewportSize({ width: 1280, height: 800 })
  }
  await page.reload()
  await page.getByRole('button', { name: /Shared writing/ }).first().click()
  await page.getByRole('button', { name: 'Notebooks', exact: true }).click()
  await page.getByRole('button', { name: /Plans/ }).click()
  await page.getByRole('button', { name: /First page/ }).click()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('A shared idea').waitFor()
  assert.equal(await page.getByLabel('Page title').inputValue(), 'First page')
  await page.getByRole('textbox', { name: 'Notebook page body' }).fill('Second version')
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByText('Revision 2 of 2').waitFor()
  await page.getByRole('button', { name: 'Revision history' }).click()
  await page.getByRole('button', { name: /Revision 1 · First page/ }).click()
  await page.getByText('Viewing an earlier revision').waitFor()
  await page.getByRole('button', { name: 'Restore revision 1' }).click()
  await page.getByText('Revision 3 of 3').waitFor()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('A shared idea').waitFor()
  if (process.env.JM_NOTEBOOK_DESKTOP_SCREENSHOT) {
    if (process.env.JM_NOTEBOOK_DARK) await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: process.env.JM_NOTEBOOK_DESKTOP_SCREENSHOT })
  }
  await page.setViewportSize({ width: 393, height: 852 })
  if (process.env.JM_NOTEBOOK_DARK) await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => document.querySelectorAll('*').forEach((element) => { element.scrollTop = 0 }))
  if (process.env.JM_NOTEBOOK_EDITOR_SCREENSHOT) await page.screenshot({ path: process.env.JM_NOTEBOOK_EDITOR_SCREENSHOT })
  await page.getByRole('textbox', { name: 'Notebook page body' }).fill('Uncommitted draft')
  await page.getByRole('button', { name: 'Close page' }).click()
  await page.getByText('This page has unsaved changes.').waitFor()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('Uncommitted draft').waitFor()
  await page.getByRole('button', { name: 'Close page' }).click()
  await page.getByRole('button', { name: 'Discard draft' }).click()
  await page.getByRole('button', { name: 'All notebooks' }).click()
  await page.getByLabel('Search pages').fill('A shared idea')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByRole('button', { name: /First page/ }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  if (process.env.JM_NOTEBOOK_SCREENSHOT) await page.screenshot({ path: process.env.JM_NOTEBOOK_SCREENSHOT })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('button', { name: 'People', exact: true }).click()
  await page.getByLabel('Role', { exact: true }).selectOption('editor')
  await page.getByRole('button', { name: 'Create link' }).click()
  const link = await page.getByLabel('Invitation link').inputValue()

  const second = await browser.newPage({ viewport: { width: 393, height: 852 } })
  second.setDefaultTimeout(10000)
  const secondCdp = await second.context().newCDPSession(second)
  await secondCdp.send('WebAuthn.enable')
  await secondCdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  await second.goto(link)
  await second.getByLabel('Your name').fill('Alex')
  await second.getByRole('button', { name: 'Create account with passkey' }).click()
  await second.getByText('Waiting for Space owner approval').waitFor()
  await page.getByRole('button', { name: 'Confirm Alex' }).click()
  await second.getByRole('button', { name: 'Continue without a model' }).click()
  await second.setViewportSize({ width: 1280, height: 800 })
  await second.getByRole('button', { name: /Shared writing/ }).first().click()
  await second.getByRole('button', { name: 'Notebooks', exact: true }).click()
  await second.getByRole('button', { name: /Plans/ }).click()
  await second.getByRole('button', { name: /First page/ }).click()
  await second.getByRole('textbox', { name: 'Notebook page body' }).getByText('A shared idea').waitFor()
  await second.setViewportSize({ width: 393, height: 852 })

  await page.getByRole('button', { name: 'Notebooks', exact: true }).click()
  await page.getByRole('button', { name: /Plans/ }).click()
  await page.getByRole('button', { name: /First page/ }).click()
  await page.getByRole('textbox', { name: 'Notebook page body' }).fill('Writer draft')
  await second.getByRole('textbox', { name: 'Notebook page body' }).fill('Alex edit')
  await second.getByRole('button', { name: 'Save page' }).click()
  await second.getByText('Revision 4 of 4').waitFor()
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByText('Another member saved revision 4').waitFor()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('Writer draft').waitFor()
  await page.getByRole('button', { name: 'Close page' }).click()
  await page.getByRole('button', { name: 'Discard draft' }).click()
  await page.getByRole('button', { name: 'People', exact: true }).click()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await second.reload()
  await second.getByRole('button', { name: /Shared writing/ }).waitFor({ state: 'detached' })
  assert.equal(await second.getByRole('textbox', { name: 'Notebook page body' }).count(), 0)
  await second.context().close()
  console.log('Two passkey members share a notebook, detect a collision and lose access on removal.')
} finally {
  await browser?.close()
  app.kill('SIGTERM')
  await new Promise((done) => app.once('exit', done))
  rmSync(home, { recursive: true, force: true })
}
