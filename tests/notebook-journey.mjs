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
  if (process.env.JM_NOTEBOOK_DARK) await page.emulateMedia({ colorScheme: 'dark' })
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
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByLabel('New notebook').fill('Plans')
  await page.getByRole('button', { name: 'Create notebook' }).click()
  try { await page.getByRole('button', { name: 'New page' }).click() }
  catch (error) {
    console.error('Notebook creation state:', (await page.locator('body').innerText()).slice(0, 2000))
    throw error
  }
  await page.getByLabel('Page title').fill('First page')
  await page.getByRole('textbox', { name: 'Notebook page body' }).fill('A shared idea')
  const writing = page.getByRole('textbox', { name: 'Notebook page body' })
  await writing.press('Enter')
  await writing.type('Second paragraph')
  if (process.env.JM_NOTEBOOK_PAGE_DESKTOP_SCREENSHOT || process.env.JM_NOTEBOOK_PAGE_PHONE_SCREENSHOT) {
    await writing.evaluate((element) => element.blur())
    if (process.env.JM_NOTEBOOK_PAGE_DESKTOP_SCREENSHOT) await page.screenshot({ path: process.env.JM_NOTEBOOK_PAGE_DESKTOP_SCREENSHOT })
    if (process.env.JM_NOTEBOOK_PAGE_PHONE_SCREENSHOT) {
      await page.setViewportSize({ width: 393, height: 852 })
      await page.screenshot({ path: process.env.JM_NOTEBOOK_PAGE_PHONE_SCREENSHOT })
      await page.setViewportSize({ width: 1280, height: 800 })
    }
  }
  await writing.getByText('A shared idea').click()
  await page.getByRole('button', { name: 'Text style' }).click()
  await page.getByRole('menuitemradio', { name: 'Heading 2' }).click()
  const rhythmAligned = () => {
    const blocks = document.querySelectorAll('.surface .ProseMirror > *')
    if (blocks.length !== 2 || blocks[0].tagName !== 'H2' || blocks[1].tagName !== 'P') return false
    const height = blocks[0].getBoundingClientRect().height
    const distance = blocks[1].getBoundingClientRect().top - blocks[0].getBoundingClientRect().top
    return Math.abs(height / 26 - Math.round(height / 26)) < 0.02 &&
      Math.abs(distance / 26 - Math.round(distance / 26)) < 0.02
  }
  await page.waitForFunction(rhythmAligned, undefined, { timeout: 5000 })
  await page.setViewportSize({ width: 393, height: 852 })
  await page.waitForFunction(rhythmAligned, undefined, { timeout: 5000 })
  assert.equal(await page.locator('.page-scroll').evaluate((element) => element.scrollTop), 0, 'the title stays visible while editing a short phone page')
  await page.getByRole('button', { name: 'Text style' }).click()
  await page.getByRole('menu', { name: 'Text style' }).waitFor()
  if (process.env.JM_NOTEBOOK_STYLE_MENU_SCREENSHOT)
    await page.screenshot({ path: process.env.JM_NOTEBOOK_STYLE_MENU_SCREENSHOT })
  await page.keyboard.press('ArrowDown')
  assert.ok(await page.getByRole('menuitemradio', { name: 'Heading 1' }).evaluate(
    (button) => button === document.activeElement), 'style menu accepts arrow navigation')
  await page.keyboard.press('Escape')
  await page.getByRole('menu', { name: 'Text style' }).waitFor({ state: 'hidden' })
  await writing.waitFor()
  await page.getByRole('button', { name: 'Text style' }).click()
  await writing.click()
  await page.getByRole('menu', { name: 'Text style' }).waitFor({ state: 'hidden' })
  if (process.env.JM_NOTEBOOK_RHYTHM_SCREENSHOT)
    await page.screenshot({ path: process.env.JM_NOTEBOOK_RHYTHM_SCREENSHOT })
  await page.setViewportSize({ width: 1280, height: 800 })
  await writing.getByText('A shared idea').click()
  await page.getByRole('button', { name: 'Text style' }).click()
  await page.getByRole('menuitemradio', { name: 'Text', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.surface .ProseMirror')?.firstElementChild?.tagName === 'P')
  await writing.fill('A shared idea travels through a long opening paragraph with enough words to wrap across several lines on a phone while remaining readable on a desktop screen.')
  await writing.press('ControlOrMeta+A')
  await page.getByRole('button', { name: 'Underline' }).click()
  await writing.locator('u').first().waitFor()
  await writing.press('ControlOrMeta+A')
  await page.getByRole('button', { name: 'Circle selected words' }).click()
  await page.locator('[data-ink-shape="circle"]').first().waitFor()
  const wideMarks = await page.locator('[data-ink-shape="circle"]').count()
  await page.setViewportSize({ width: 393, height: 852 })
  await page.waitForFunction((wide) =>
    document.querySelectorAll('[data-ink-shape="circle"]').length > wide, wideMarks)
  const saveBounds = await page.getByRole('button', { name: 'Save page' }).boundingBox()
  assert.ok(saveBounds && saveBounds.x >= 0 && saveBounds.x + saveBounds.width <= 393,
    'Save stays visible while writing tools overflow on a phone')
  if (process.env.JM_NOTEBOOK_TEXT_INK_SCREENSHOT) {
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges()
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    })
    await page.screenshot({ path: process.env.JM_NOTEBOOK_TEXT_INK_SCREENSHOT })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByRole('status', { name: 'Saved revision 1 of 1' }).waitFor()
  await page.locator('[data-ink-shape="circle"]').first().waitFor()
  await page.getByRole('textbox', { name: 'Notebook page body' }).focus()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'New page' }).waitFor()
  if (process.env.JM_NOTEBOOK_BOOK_SCREENSHOT) {
    await page.setViewportSize({ width: 393, height: 852 })
    if (process.env.JM_NOTEBOOK_DARK) await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: process.env.JM_NOTEBOOK_BOOK_SCREENSHOT })
    await page.setViewportSize({ width: 1280, height: 800 })
  }
  await page.reload()
  await page.getByRole('button', { name: /Shared writing/ }).first().click()
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: /Plans/ }).click()
  await page.getByRole('button', { name: /First page/ }).click()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('A shared idea').waitFor()
  await page.getByRole('textbox', { name: 'Notebook page body' }).locator('u').first().waitFor()
  await page.locator('[data-ink-shape="circle"]').first().waitFor()
  await page.getByRole('button', { name: 'Rename page' }).click()
  assert.equal(await page.getByLabel('Page title').evaluate((field) => field === document.activeElement), true)
  assert.equal(await page.getByLabel('Page title').inputValue(), 'First page')
  await page.getByRole('textbox', { name: 'Notebook page body' }).fill(
    'Second idea travels through a long opening paragraph with enough words to wrap across several lines on a phone while staying on fewer lines on a desktop screen. The highlighted version follows the text.')
  await page.getByRole('textbox', { name: 'Notebook page body' }).press('ControlOrMeta+A')
  await page.getByRole('button', { name: 'Underline' }).click()
  await page.getByRole('textbox', { name: 'Notebook page body' }).press('ArrowRight')
  assert.equal(await page.getByRole('textbox', { name: 'Notebook page body' }).locator('u').count(), 0)
  await page.waitForFunction(() => !document.querySelector('[data-ink-shape]'))
  const highlightedWord = async () => page.evaluate(() => {
    const paragraph = document.querySelector('.surface .ProseMirror p')
    if (!paragraph) throw Error('Paragraph is missing')
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
    let text
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.includes('version')) { text = walker.currentNode; break }
    }
    if (!text) throw Error('version is missing')
    const range = document.createRange()
    const start = text.textContent.indexOf('version')
    range.setStart(text, start)
    range.setEnd(text, start + 'version'.length)
    const { left, right, top, bottom } = range.getBoundingClientRect()
    return { left, right, y: (top + bottom) / 2, top, bottom }
  })
  await page.getByRole('button', { name: 'Highlighter' }).click()
  const wordToHighlight = await highlightedWord()
  await page.mouse.move(wordToHighlight.left + 2, wordToHighlight.y)
  await page.mouse.down()
  await page.mouse.move(wordToHighlight.right - 2, wordToHighlight.y, { steps: 12 })
  await page.mouse.up()
  await page.locator('[data-ink-shape="highlight"]').waitFor()
  assert.equal(await page.locator('mark[data-ink="highlight"]').textContent(), 'version')
  if (process.env.JM_NOTEBOOK_TEXT_HIGHLIGHT_DESKTOP_SCREENSHOT) {
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    await page.screenshot({ path: process.env.JM_NOTEBOOK_TEXT_HIGHLIGHT_DESKTOP_SCREENSHOT })
  }
  const desktopMark = await page.locator('mark[data-ink="highlight"]').boundingBox()
  assert.ok(desktopMark)
  await page.setViewportSize({ width: 393, height: 852 })
  await page.waitForFunction(() => {
    const mark = document.querySelector('[data-ink-shape="highlight"]')?.getBoundingClientRect()
    const word = document.querySelector('mark[data-ink="highlight"]')?.getBoundingClientRect()
    return mark && word && Math.abs(mark.top - word.top) < 12 &&
      mark.left >= word.left - 12 && mark.right <= word.right + 12
  })
  const phoneMark = await page.locator('mark[data-ink="highlight"]').boundingBox()
  assert.ok(phoneMark && phoneMark.y > desktopMark.y + 20,
    'The highlighted word moves with wrapped text on a phone')
  if (process.env.JM_NOTEBOOK_TEXT_HIGHLIGHT_SCREENSHOT) {
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    await page.screenshot({ path: process.env.JM_NOTEBOOK_TEXT_HIGHLIGHT_SCREENSHOT })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('button', { name: 'Highlighter' }).click()
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByRole('status', { name: 'Saved revision 2 of 2' }).waitFor()
  const savedHighlight = await page.evaluate(async () => {
    const post = async (path, body) => (await (await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json())
    const state = await post('/state', {})
    const space = state.sections.find((entry) => entry.name === 'Shared writing')
    const books = await post('/notebooks', { action: 'list', scope: space.id, epoch: space.epoch })
    return (await post('/notebooks', { action: 'read', scope: space.id, epoch: space.epoch,
      page: books[0].pages[0].id })).tree.doc
  })
  assert.ok(JSON.stringify(savedHighlight).includes('"shape":"highlight"'),
    'A text-anchored highlight is stored in ProseMirror JSON')
  await page.reload()
  await page.getByRole('button', { name: /Shared writing/ }).first().click()
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: /Plans/ }).click()
  await page.getByRole('button', { name: /First page/ }).click()
  assert.equal(await page.locator('mark[data-ink="highlight"]').textContent(), 'version')
  await page.getByRole('textbox', { name: 'Notebook page body' }).focus()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /First page/ }).waitFor()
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
  await second.getByRole('button', { name: /Shared writing/ }).first().click()
  await second.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await second.getByRole('button', { name: /Plans/ }).click()
  await second.getByRole('button', { name: /First page/ }).click()
  assert.equal(await second.locator('mark[data-ink="highlight"]').textContent(), 'version',
    'A second member sees the saved text-anchored highlight')
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: /Plans/ }).click()
  await page.getByRole('button', { name: /First page/ }).click()
  await page.getByRole('button', { name: 'Pen' }).click()
  await page.getByRole('button', { name: 'Eraser' }).click()
  const wordToErase = await highlightedWord()
  await page.mouse.move(wordToErase.left - 4, wordToErase.y)
  await page.mouse.down()
  await page.mouse.move(wordToErase.right + 4, wordToErase.y, { steps: 12 })
  await page.mouse.up()
  await page.locator('mark[data-ink="highlight"]').waitFor({ state: 'detached' })
  await page.getByRole('textbox', { name: 'Notebook page body' }).focus()
  await page.keyboard.press('ControlOrMeta+Z')
  await page.locator('mark[data-ink="highlight"]').waitFor()
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await page.locator('mark[data-ink="highlight"]').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Eraser' }).click()
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByRole('status', { name: 'Saved revision 3 of 3' }).waitFor()
  await page.reload()
  await page.getByRole('button', { name: /Shared writing/ }).first().click()
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: /Plans/ }).click()
  await page.getByRole('button', { name: /First page/ }).click()
  assert.equal(await page.locator('mark[data-ink="highlight"]').count(), 0)
  await page.getByRole('button', { name: 'Pen' }).click()
  await page.waitForFunction(() => document.querySelector('[aria-label="Pen"]')
    ?.getAttribute('aria-pressed') === 'true')
  const word = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector('.surface .ProseMirror p'), NodeFilter.SHOW_TEXT)
    let text
    while (walker.nextNode()) {
      if (walker.currentNode.textContent.includes('version')) { text = walker.currentNode; break }
    }
    if (!text) throw Error('The word to mark is missing')
    const start = text.textContent.indexOf('version')
    const range = document.createRange()
    range.setStart(text, start)
    range.setEnd(text, start + 'version'.length)
    const box = range.getBoundingClientRect()
    return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2,
      rx: box.width / 2 + 5, ry: box.height / 2 + 5 }
  })
  await page.mouse.move(word.x + word.rx, word.y)
  await page.mouse.down()
  for (let step = 1; step <= 32; step++) {
    const angle = step * Math.PI / 16
    await page.mouse.move(word.x + Math.cos(angle) * word.rx,
      word.y + Math.sin(angle) * word.ry)
  }
  await page.mouse.up()
  await page.locator('[data-ink-shape="circle"]').first().waitFor()
  assert.equal(await page.locator('mark[data-ink="circle"]').first().textContent(), 'version')
  await page.getByRole('button', { name: 'Pen' }).click()
  if (process.env.JM_NOTEBOOK_PEN_MARK_SCREENSHOT)
    await page.screenshot({ path: process.env.JM_NOTEBOOK_PEN_MARK_SCREENSHOT })
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByRole('status', { name: 'Saved revision 4 of 4' }).waitFor()
  await page.locator('[data-ink-shape="circle"]').first().waitFor()
  assert.equal(await page.locator('mark[data-ink="circle"]').first().textContent(), 'version')
  const drawn = await page.evaluate(async () => {
    const post = async (path, body) => (await (await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json())
    const state = await post('/state', {})
    const section = state.sections.find((space) => space.name === 'Shared writing')
    const books = await post('/notebooks', { action: 'list', scope: section.id, epoch: section.epoch })
    return (await post('/notebooks', { action: 'read', scope: section.id,
      epoch: section.epoch, page: books[0].pages[0].id })).tree
  })
  assert.equal(drawn.ink.strokes.length, 0, 'A recognised pen loop is not saved twice as freehand ink')
  await page.getByRole('button', { name: 'Revision history' }).click()
  await page.getByRole('button', { name: /Revision 1 · First page/ }).click()
  await page.getByText('Viewing an earlier revision').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Pen' }).isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: 'Highlighter' }).isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: 'Eraser' }).count(), 0)
  await page.getByRole('button', { name: 'Restore revision 1' }).click()
  await page.getByRole('status', { name: 'Saved revision 5 of 5' }).waitFor()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('A shared idea').waitFor()
  await page.locator('[data-ink-shape="circle"]').first().waitFor()
  await page.getByRole('button', { name: 'Pen' }).click()
  await page.waitForFunction(() => document.querySelector('[aria-label="Pen"]')
    ?.getAttribute('aria-pressed') === 'true')
  const canvas = await page.getByLabel('Notebook ink canvas').boundingBox()
  assert.ok(canvas)
  await page.mouse.move(canvas.x + 80, canvas.y + 220)
  await page.mouse.down()
  await page.mouse.move(canvas.x + 130, canvas.y + 235, { steps: 12 })
  await page.mouse.up()
  await page.getByRole('button', { name: 'Highlighter' }).click()
  await page.mouse.move(canvas.x + 80, canvas.y + 300)
  await page.mouse.down()
  await page.mouse.move(canvas.x + 130, canvas.y + 310, { steps: 12 })
  await page.mouse.up()
  if (process.env.JM_NOTEBOOK_HIGHLIGHTER_SCREENSHOT)
    await page.screenshot({ path: process.env.JM_NOTEBOOK_HIGHLIGHTER_SCREENSHOT })
  await page.setViewportSize({ width: 393, height: 852 })
  await page.waitForFunction(() => {
    const frame = document.querySelector('.toolbar-tools')?.getBoundingClientRect()
    const selected = document.querySelector('[data-ink-tool="highlighter"]')?.getBoundingClientRect()
    return frame && selected && selected.left >= frame.left && selected.right <= frame.right
  })
  if (process.env.JM_NOTEBOOK_HIGHLIGHTER_PHONE_SCREENSHOT)
    await page.screenshot({ path: process.env.JM_NOTEBOOK_HIGHLIGHTER_PHONE_SCREENSHOT })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('button', { name: 'Eraser' }).click()
  await page.setViewportSize({ width: 393, height: 852 })
  await page.waitForFunction(() => {
    const frame = document.querySelector('.toolbar-tools')?.getBoundingClientRect()
    const selected = document.querySelector('[data-ink-tool="eraser"]')?.getBoundingClientRect()
    return frame && selected && selected.left >= frame.left && selected.right <= frame.right
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  const restoredCanvas = await page.getByLabel('Notebook ink canvas').boundingBox()
  assert.ok(restoredCanvas)
  await page.mouse.move(restoredCanvas.x + 80, restoredCanvas.y + 300)
  await page.mouse.down()
  await page.mouse.move(restoredCanvas.x + 130, restoredCanvas.y + 310, { steps: 12 })
  await page.mouse.up()
  const erasedPixels = await page.getByLabel('Notebook ink canvas').evaluate((canvas) => canvas.toDataURL())
  await page.keyboard.press('ControlOrMeta+Z')
  await page.waitForFunction((erased) =>
    document.querySelector('[aria-label="Notebook ink canvas"]').toDataURL() !== erased, erasedPixels)
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await page.waitForFunction((erased) =>
    document.querySelector('[aria-label="Notebook ink canvas"]').toDataURL() === erased, erasedPixels)
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByRole('status', { name: 'Saved revision 6 of 6' }).waitFor()
  const ink = await page.evaluate(async () => {
    const post = async (path, body) => (await (await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json())
    const state = await post('/state', {})
    const scope = state.sections.find((space) => space.name === 'Shared writing').id
    const epoch = state.sections.find((space) => space.id === scope).epoch
    const books = await post('/notebooks', { action: 'list', scope, epoch })
    const result = await post('/notebooks', { action: 'read', scope, epoch, page: books[0].pages[0].id })
    return result.tree.ink
  })
  assert.equal(ink.strokes.length, 2)
  assert.equal(typeof ink.strokes[0].id, 'string')
  assert.equal(ink.strokes[0].points.length > 1, true)
  assert.equal(ink.strokes[1].tool, 'highlighter')
  assert.equal(ink.strokes[1].width, 18)
  assert.deepEqual(ink.deleted, [ink.strokes[1].id], 'Eraser tombstones only the touched highlighter')
  await page.getByRole('button', { name: 'Eraser' }).click()
  if (process.env.JM_NOTEBOOK_DESKTOP_SCREENSHOT) {
    if (process.env.JM_NOTEBOOK_DARK) await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: process.env.JM_NOTEBOOK_DESKTOP_SCREENSHOT })
  }
  await page.setViewportSize({ width: 393, height: 852 })
  if (process.env.JM_NOTEBOOK_DARK) await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => document.querySelectorAll('*').forEach((element) => { element.scrollTop = 0 }))
  const pageTitle = await page.locator('.page-signpost').boundingBox()
  assert.ok(pageTitle && pageTitle.height <= 44, 'Transit page heading stays on one line on a phone')
  const writingTools = await page.getByRole('toolbar', { name: 'Writing tools' }).boundingBox()
  assert.ok(writingTools && writingTools.y >= 0 && writingTools.y + writingTools.height <= 852,
    'Writing tools remain visible on the phone')
  assert.equal(await page.evaluate(() => {
    const tools = document.querySelector('[aria-label="Writing tools"]')
    const rect = tools.getBoundingClientRect()
    return tools.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  }), true, 'Writing tools are not covered by the page')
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
  await second.reload()
  await second.setViewportSize({ width: 1280, height: 800 })
  await second.getByRole('button', { name: /Shared writing/ }).first().click()
  await second.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await second.getByRole('button', { name: /Plans/ }).click()
  await second.getByRole('button', { name: /First page/ }).click()
  await second.getByRole('textbox', { name: 'Notebook page body' }).getByText('A shared idea').waitFor()
  await second.setViewportSize({ width: 393, height: 852 })

  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: /Plans/ }).click()
  await page.getByRole('button', { name: /First page/ }).click()
  await page.getByRole('textbox', { name: 'Notebook page body' }).fill('Writer draft')
  await second.getByText('Writer is editing').waitFor()
  await second.getByRole('textbox', { name: 'Notebook page body' }).fill('Alex edit')
  await second.getByRole('button', { name: 'Pen' }).click()
  await second.waitForFunction(() => document.querySelector('[aria-label="Pen"]')
    ?.getAttribute('aria-pressed') === 'true')
  const secondCanvas = await second.getByLabel('Notebook ink canvas').boundingBox()
  assert.ok(secondCanvas)
  await second.mouse.move(secondCanvas.x + 90, secondCanvas.y + 300)
  await second.mouse.down()
  await second.mouse.move(secondCanvas.x + 160, secondCanvas.y + 310, { steps: 12 })
  await second.mouse.up()
  await second.getByRole('button', { name: 'Save page' }).click()
  await second.getByRole('status', { name: 'Saved revision 7 of 7' }).waitFor()
  await page.getByText('Another member saved revision 7').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Save page' }).isDisabled(), true)
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('Writer draft').waitFor()
  await page.getByRole('region', { name: 'Compare page versions' }).getByText('Alex edit').waitFor()
  await page.getByRole('button', { name: 'Combine both versions for review' }).click()
  await page.getByRole('alert').filter({ hasText: 'Page changed' }).waitFor({ state: 'detached' })
  await page.getByText('Both versions are in the page. Review and remove duplicate passages').waitFor()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('Alex edit').waitFor()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('Writer draft').waitFor()
  await page.getByRole('button', { name: 'Save page' }).click()
  await page.getByRole('status', { name: 'Saved revision 8 of 8' }).waitFor()
  await second.getByRole('status', { name: 'Saved revision 8 of 8' }).waitFor()
  await second.getByRole('textbox', { name: 'Notebook page body' }).getByText('Writer draft').waitFor()
  await second.getByText('Writer is editing').waitFor({ state: 'detached' })
  const merged = await page.evaluate(async () => {
    const post = async (path, body) => (await (await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json())
    const state = await post('/state', {})
    const scope = state.sections.find((space) => space.name === 'Shared writing').id
    const epoch = state.sections.find((space) => space.id === scope).epoch
    const books = await post('/notebooks', { action: 'list', scope, epoch })
    return (await post('/notebooks', { action: 'read', scope, epoch, page: books[0].pages[0].id })).tree
  })
  assert.equal(merged.ink.strokes.length, 2, 'Merged ink omits the erased highlighter')
  assert.deepEqual(merged.ink.deleted, [ink.strokes[1].id],
    'The second member retains the highlighter tombstone during merge')
  const words = JSON.stringify(merged.doc)
  assert.ok(words.includes('Alex edit') && words.includes('Writer draft'),
    'Both members’ text remains in the saved revision')
  assert.equal(merged.doc.content[0].content[0].text, 'Alex edit')
  await page.getByRole('button', { name: 'Ask about saved page text' }).click()
  await page.getByRole('button', { name: /Page: First page/ }).waitFor()
  await page.setViewportSize({ width: 393, height: 852 })
  await page.waitForFunction(() => {
    const area = document.querySelector('tr-composer textarea')
    return area && area.clientHeight >= area.scrollHeight - 1
  })
  assert.equal(await page.evaluate(() => {
    const [first, second] = [...document.querySelectorAll('.hear-actions button')]
      .map((button) => button.getBoundingClientRect())
    return first && second && (first.right <= second.left || first.bottom <= second.top)
  }), true, 'Composer actions do not overlap on a phone')
  if (process.env.JM_NOTEBOOK_CHAT_SCREENSHOT)
    await page.screenshot({ path: process.env.JM_NOTEBOOK_CHAT_SCREENSHOT })
  await page.setViewportSize({ width: 1280, height: 800 })
  const sentPage = page.waitForRequest((request) =>
    request.url().endsWith('/command') && request.postDataJSON()?.action === 'ask')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const pageRequest = (await sentPage).postDataJSON()
  assert.equal(pageRequest.page.head, 8)
  assert.equal(typeof pageRequest.page.id, 'string')
  await page.getByText('Review the text on this Notebook page.').last().waitFor()
  await page.getByRole('button', { name: 'People', exact: true }).click()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await second.reload()
  await second.getByRole('button', { name: /Shared writing/ }).waitFor({ state: 'detached' })
  assert.equal(await second.getByRole('textbox', { name: 'Notebook page body' }).count(), 0)
  await second.context().close()

  const legacyBody = 'Old draft\n\n- [ ] Literal list'
  const legacyId = await page.evaluate(async (body) => {
    const post = async (path, payload) => (await (await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })).json())
    const state = await post('/state', {})
    const space = state.sections.find((entry) => entry.name === 'Shared writing')
    const id = crypto.randomUUID()
    await post('/command', { action: 'save', scope: space.id, epoch: space.epoch,
      key: crypto.randomUUID(), id, base: 0,
      title: 'Legacy plan', body })
    return id
  }, legacyBody)
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: 'Import documents' }).click()
  await page.getByRole('button', { name: /Imported documents/ }).click()
  await page.getByRole('button', { name: /Legacy plan/ }).click()
  await page.getByRole('textbox', { name: 'Notebook page body' }).getByText('Literal list').waitFor()
  await page.getByRole('heading', { name: 'Write: Legacy plan' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Rename page' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Pen' }).isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: 'Highlighter' }).isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: 'Save page' }).count(), 0)
  await page.getByRole('textbox', { name: 'Notebook page body' }).focus()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Legacy plan/ }).waitFor()
  await page.getByRole('button', { name: 'Documents', exact: true }).click()
  await page.getByRole('button', { name: /Legacy plan/ }).waitFor()
  await page.evaluate(async (id) => {
    const post = async (path, payload) => (await (await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })).json())
    const state = await post('/state', {})
    const space = state.sections.find((entry) => entry.name === 'Shared writing')
    await post('/command', { action: 'save', scope: space.id, epoch: space.epoch,
      key: crypto.randomUUID(), id, base: 1,
      title: 'Legacy plan', body: 'New legacy revision remains readable' })
  }, legacyId)
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: 'Update imported documents' }).waitFor()
  if (process.env.JM_NOTEBOOK_RECONCILE_SCREENSHOT) {
    await page.setViewportSize({ width: 393, height: 852 })
    await page.screenshot({ path: process.env.JM_NOTEBOOK_RECONCILE_SCREENSHOT })
    await page.setViewportSize({ width: 1280, height: 800 })
  }
  await page.getByRole('button', { name: 'Update imported documents' }).click()
  await page.getByRole('button', { name: /Imported documents/ }).click()
  await page.getByRole('button', { name: /Legacy plan/ }).click()
  await page.getByRole('textbox', { name: 'Notebook page body' })
    .getByText('New legacy revision remains readable').waitFor()
  console.log('Two members share ink safely; legacy Documents import while originals stay readable.')
} finally {
  await browser?.close()
  app.kill('SIGTERM')
  await new Promise((done) => app.once('exit', done))
  rmSync(home, { recursive: true, force: true })
}
