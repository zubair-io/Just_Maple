import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium } from 'playwright'

const server = createServer(async (request, response) => {
  const name = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html'
  if (!/^[\w.-]+$/.test(name)) return response.writeHead(404).end()
  try {
    const body = await readFile(new URL('../dist/public/' + name, import.meta.url))
    const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html'
    response.writeHead(200, { 'content-type': type }).end(body)
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.route('**/app.js', (route) => route.abort())
  await page.goto(origin)
  await page.getByRole('status').getByRole('link', { name: 'Reload Just Maple' }).waitFor()
  assert.match(await page.locator('body').innerText(), /Opening your Spaces/)
  if (process.env.JM_STARTUP_SCREENSHOT) {
    mkdirSync(dirname(process.env.JM_STARTUP_SCREENSHOT), { recursive: true })
    await page.screenshot({ path: process.env.JM_STARTUP_SCREENSHOT })
  }

  await page.unroute('**/app.js')
  await page.reload()
  await page.getByText('Connecting to Just Maple').waitFor()
  await page.locator('.startup').waitFor({ state: 'detached' })
  console.log('Startup recovery is visible without JavaScript and replaced after Angular loads.')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
}
