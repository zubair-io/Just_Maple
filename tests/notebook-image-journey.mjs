import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'

const socket = createServer()
await new Promise((done) => socket.listen(0, '127.0.0.1', done))
const port = socket.address().port
await new Promise((done) => socket.close(done))
const home = mkdtempSync(tmpdir() + '/jm-notebook-image-')
const origin = `http://localhost:${port}`
const app = spawn('bun', ['src/server/main.ts'], {
  env: { ...process.env, JM_DATA: home, JM_ORIGIN: origin, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stderr = ''
app.stderr.on('data', (bytes) => { stderr += bytes.toString().slice(0, 500) })
let browser
async function virtualPasskey(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
}
async function loadedImage(page) {
  await page.waitForFunction(() => {
    const image = document.querySelector('.surface .ProseMirror img')
    return image instanceof HTMLImageElement && image.complete && image.naturalWidth === 128
  })
}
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
  const owner = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  owner.setDefaultTimeout(10000)
  if (process.env.JM_NOTEBOOK_DARK) await owner.emulateMedia({ colorScheme: 'dark' })
  await virtualPasskey(owner)
  await owner.goto(origin)
  await owner.getByLabel('Your name').fill('Writer')
  await owner.getByRole('button', { name: 'Create account with passkey' }).click()
  await owner.getByRole('button', { name: 'Continue without a model' }).click()
  await owner.getByRole('button', { name: 'New space', exact: true }).click()
  await owner.getByLabel('Space name').fill('Shared writing')
  await owner.getByRole('button', { name: 'Create space', exact: true }).click()
  await owner.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await owner.getByLabel('New notebook').fill('Plans')
  await owner.getByRole('button', { name: 'Create notebook' }).click()
  await owner.getByRole('button', { name: 'New page' }).click()
  await owner.getByLabel('Page title').fill('Attached photo')
  await owner.getByRole('textbox', { name: 'Notebook page body' }).fill('An image from the shared notebook.')
  await owner.getByRole('button', { name: 'Save page' }).click()
  await owner.getByRole('status', { name: 'Saved revision 1 of 1' }).waitFor()
  await owner.locator('input[type=file][accept^="image/"]').setInputFiles({
    name: 'sample.png', mimeType: 'image/png',
    buffer: readFileSync('src/apple/JustMaple/Assets.xcassets/AppIcon.appiconset/maple128.png'),
  })
  await loadedImage(owner)
  await owner.getByRole('button', { name: 'Save page' }).click()
  await owner.getByRole('status', { name: 'Saved revision 2 of 2' }).waitFor()
  if (process.env.JM_NOTEBOOK_IMAGE_DESKTOP_SCREENSHOT)
    await owner.screenshot({ path: process.env.JM_NOTEBOOK_IMAGE_DESKTOP_SCREENSHOT })
  if (process.env.JM_NOTEBOOK_IMAGE_SCREENSHOT) {
    await owner.setViewportSize({ width: 393, height: 852 })
    await owner.screenshot({ path: process.env.JM_NOTEBOOK_IMAGE_SCREENSHOT })
    await owner.setViewportSize({ width: 1280, height: 800 })
  }
  await owner.reload()
  await owner.getByRole('button', { name: /Shared writing/ }).first().click()
  await owner.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await owner.getByRole('button', { name: /Plans/ }).click()
  await owner.getByRole('button', { name: /Attached photo/ }).click()
  await loadedImage(owner)
  await owner.getByRole('textbox', { name: 'Notebook page body' }).focus()
  await owner.keyboard.press('Escape')
  await owner.getByRole('button', { name: 'People', exact: true }).click()
  await owner.getByLabel('Role', { exact: true }).selectOption('viewer')
  await owner.getByRole('button', { name: 'Create link' }).click()
  const invite = await owner.getByLabel('Invitation link').inputValue()

  const reader = await browser.newPage({ viewport: { width: 393, height: 852 } })
  reader.setDefaultTimeout(10000)
  if (process.env.JM_NOTEBOOK_DARK) await reader.emulateMedia({ colorScheme: 'dark' })
  await virtualPasskey(reader)
  await reader.goto(invite)
  await reader.getByLabel('Your name').fill('Reader')
  await reader.getByRole('button', { name: 'Create account with passkey' }).click()
  await reader.getByText('Waiting for Space owner approval').waitFor()
  await owner.getByRole('button', { name: 'Confirm Reader' }).click()
  await reader.getByRole('button', { name: 'Continue without a model' }).click()
  await reader.getByRole('button', { name: /Shared writing/ }).first().click()
  await reader.getByRole('button', { name: 'Options' }).click()
  await reader.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await reader.getByRole('button', { name: /Plans/ }).click()
  await reader.getByRole('button', { name: /Attached photo/ }).click()
  await loadedImage(reader)
  const imageSource = await reader.getByRole('img', { name: 'sample.png' }).getAttribute('src')
  assert.ok(imageSource?.startsWith('/notebooks/assets/'))
  await reader.getByRole('status', { name: 'Saved revision 2 of 2' }).waitFor()
  if (process.env.JM_NOTEBOOK_IMAGE_SHARED_SCREENSHOT)
    await reader.screenshot({ path: process.env.JM_NOTEBOOK_IMAGE_SHARED_SCREENSHOT })
  await owner.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await owner.getByRole('button', { name: /Plans/ }).click()
  await owner.getByRole('button', { name: /Attached photo/ }).click()
  await owner.getByRole('button', { name: 'Revision history' }).click()
  await owner.locator('.history-revision').filter({ hasText: 'Revision 2' })
    .getByRole('button', { name: 'Remove revision…' }).click()
  await owner.getByText('1 unreferenced image will also be removed.').waitFor()
  if (process.env.JM_NOTEBOOK_PURGE_SCREENSHOT)
    await owner.screenshot({ path: process.env.JM_NOTEBOOK_PURGE_SCREENSHOT })
  if (process.env.JM_NOTEBOOK_PURGE_PHONE_SCREENSHOT) {
    await owner.setViewportSize({ width: 393, height: 852 })
    await owner.screenshot({ path: process.env.JM_NOTEBOOK_PURGE_PHONE_SCREENSHOT })
    await owner.setViewportSize({ width: 1280, height: 800 })
  }
  await owner.getByRole('button', { name: 'Verify and remove permanently' }).click()
  await owner.getByRole('button', { name: /Plans/ }).click()
  await owner.getByRole('button', { name: /Content removed/ }).waitFor()
  assert.equal(await reader.evaluate(async (src) => (await fetch(src)).status, imageSource), 404,
    'A confirmed purge removes the image for every member')
  await reader.reload()
  await reader.getByRole('button', { name: /Shared writing/ }).first().click()
  await reader.getByRole('button', { name: 'Options' }).click()
  await reader.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await reader.getByRole('button', { name: /Plans/ }).click()
  await reader.getByRole('button', { name: /Content removed/ }).click()
  await reader.getByText('Content removed', { exact: true }).first().waitFor()
  await owner.getByRole('button', { name: 'People', exact: true }).click()
  await owner.getByRole('button', { name: 'Remove', exact: true }).click()
  assert.equal(await reader.evaluate(async (src) => (await fetch(src)).status, imageSource), 404,
    'Removing a member blocks the private image URL immediately')
  console.log('Notebook images survive reload, render for a second member, purge with a passkey, and deny a removed member.')
} finally {
  await browser?.close()
  app.kill('SIGTERM')
  await new Promise((done) => app.once('exit', done))
  rmSync(home, { recursive: true, force: true })
}
