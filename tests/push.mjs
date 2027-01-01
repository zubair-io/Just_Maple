import assert from 'node:assert/strict'
import { generateVAPIDKeys } from 'web-push'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
export async function trial({ a, b, option, see, click, shot, nav }) {
  if (process.env.CHROME_BIN?.includes('headless-shell'))
    throw Error('Use full Chrome for service worker notification permissions')
  const dir = process.env.JM_DATA
  assert.ok(dir.startsWith(process.cwd() + '/.local/trial.'))
  const origin = new URL(a.url()).origin
  const enabled = (page) => page.evaluate(async () => (await (await fetch('/attention')).json()).enabled)
  await option(b, 'Signed-in devices')
  await see(b, 'Turn on alerts')
  await b.evaluate(() => (Notification.requestPermission = async () => 'denied'))
  await click(b, 'Turn on alerts')
  await see(b, 'No permission granted')
  assert.equal(await enabled(b), false)
  await shot(b, 'push-denied')
  await a.context().grantPermissions(['notifications'], { origin })
  await option(a, 'Signed-in devices')
  await see(a, 'Turn on alerts')
  const cdp = await a.context().newCDPSession(a)
  let registrationId
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    for (const r of registrations) if (r.scopeURL === origin + '/') registrationId = r.registrationId
  })
  await cdp.send('ServiceWorker.enable')
  await a.evaluate((sub) => (PushManager.prototype.subscribe = async () => sub), {
    endpoint: 'https://fcm.googleapis.com/fcm/send/test-only',
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
  })
  await click(a, 'Turn on alerts')
  await see(a, 'Alerts on for this session')
  await shot(a, 'push-on')
  assert.ok(await enabled(a))
  for (let i = 0; i < 100 && !existsSync(dir + '/push-sent'); i++) await a.waitForTimeout(100)
  assert.ok(existsSync(dir + '/push-sent'))
  const token = execFileSync(
    'bun',
    [
      '-e',
      `import {Database} from 'bun:sqlite'; console.log(new Database(process.env.JM_DATA+'/app.sqlite',{readonly:true}).query("SELECT token FROM web_receipts WHERE result=201").get().token)`,
    ],
    { encoding: 'utf8' },
  ).trim()
  const permitted = (p) =>
    p.evaluate(
      async (t) => (await (await fetch('/attention', { headers: { 'X-Maple-Alert': t } })).json()).eligible,
      token,
    )
  assert.equal(await permitted(b), false)
  assert.equal(await permitted(a), true)
  const worker = a
    .context()
    .serviceWorkers()
    .find((w) => w.url() === origin + '/alerts.js')
  assert.ok(worker)
  // Headless may close a notification before a second getNotifications call.
  // Record only fulfilled calls, still invoking the native browser API.
  await worker.evaluate(() => {
    self.presented = []
    const show = self.registration.showNotification.bind(self.registration)
    self.registration.showNotification = async (title, options) => {
      await show(title, options)
      self.presented.push([title, options])
    }
  })
  await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data: token })
  for (let i = 0; i < 60 && !(await worker.evaluate(() => self.presented.length)); i++)
    await a.waitForTimeout(100)
  assert.deepEqual(await worker.evaluate(() => self.presented), [
    ['Just Maple needs your attention', { tag: token }],
  ])
  console.log(
    'Permission denial and opt in passed. Chromium accepted the generic notification from the service worker via a simulated relay.',
  )
  // Exercise the notification click handler without opening a real OS window.
  const link = await worker.evaluate(async () => {
    const open = self.clients.openWindow
    let path
    try {
      self.clients.openWindow = async (p) => {
        path = p
      }
      const e = new Event('notificationclick')
      e.notification = { close() {} }
      e.waitUntil = (promise) => {
        e.done = promise
      }
      self.dispatchEvent(e)
      await e.done
      return path
    } finally {
      self.clients.openWindow = open
    }
  })
  assert.equal(link, '/#attention')
  const page = await a.context().newPage()
  await page.goto(origin + link)
  await see(page, 'Needs you')
  await page.locator('.decision').first().click()
  await click(page, 'Keep private')
  await see(page, 'Review kept private')
  assert.equal(await permitted(a), false)
  await page.goto('about:blank')
  await page.goto(origin + link)
  await see(page, 'Nothing needs you')
  assert.equal(await page.getByRole('checkbox').count(), 0)
  await page.close()
  await click(a, 'Turn off alerts')
  await see(a, 'Alerts off')
  assert.equal(await enabled(a), false)
  console.log(
    'Only the recipient could validate the receipt. Return opened authorized Work. Resolved receipt inactive. Opt out confirmed.',
  )
}
