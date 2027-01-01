import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

// Inspect the two real WebAuthn exchanges on a disposable empty home.
export async function enrollment(page, other, url) {
  const database = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  const counts = () =>
    ['people', 'credentials', 'sessions'].map(
      (table) => database.prepare('SELECT count(*) AS n FROM ' + table).get().n,
    )
  const post = (browser, path, data) =>
    browser.request.post(url + '/auth/' + path, { headers: { Origin: url }, data })
  const exchanged = Promise.withResolvers()
  let step = 0
  await page.route(
    '**/auth/finish',
    async (route) => {
      // Never fetch and synthesize a response carrying a browser session cookie.
      // Let Chromium apply both Set-Cookie headers on the actual WebAuthn path.
      const request = route.request()
      const data = request.postDataJSON()
      if (++step === 1) {
        await route.continue()
        assert.equal((await request.response()).status(), 200)
        return
      }
      assert.deepEqual(counts(), [0, 0, 0], 'Registration alone must not persist an identity')
      const competing = await post(other, 'begin', {
        kind: 'register',
        name: 'Another person',
      })
      assert.equal(competing.status(), 200)
      assert.equal((await post(other, 'finish', data)).status(), 403)
      assert.deepEqual(counts(), [0, 0, 0])
      await route.continue()
      const response = await request.response()
      assert.equal(response.status(), 200)
      await response.finished()
      assert.deepEqual(counts(), [1, 1, 1])
      exchanged.resolve(data)
    },
    { times: 2 },
  )
  return async () => {
    const data = await exchanged.promise
    assert.equal((await post(page, 'finish', data)).status(), 401)
    assert.deepEqual(counts(), [1, 1, 1])
    assert.equal(database.prepare('SELECT count(*) n FROM draft_keys').get().n, 1)
    database.close()
    console.log('Browser received the verified session. Independent signup remained separate and assertion single-use.')
  }
}

// Hold one claimant's valid assertion until a different browser claims the link.
export async function compete({ person, link, field, click, see }) {
  const rival = await person(393)
  const database = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  const count = () => database.prepare('SELECT count(*) AS n FROM people').get().n
  const before = count()
  await rival.goto(link)
  const held = Promise.withResolvers()
  let step = 0
  await rival.route('**/auth/finish', async (route) => {
    if (++step === 1) return route.continue()
    held.resolve(route)
  })
  await field(rival, 'Your name', 'Other claimant')
  await click(rival, 'Create account with passkey')
  const paused = await Promise.race([held.promise, rival.waitForTimeout(8000).then(() => null)])
  assert.ok(paused, 'The other claimant should reach assertion')
  assert.equal(count(), before)
  return async () => {
    const rejected = await paused.fetch()
    assert.equal(rejected.status(), 410)
    await paused.fulfill({ response: rejected })
    await see(rival, 'Invitation no longer available')
    assert.equal(await rival.getByRole('button', { name: 'Create account with passkey' }).count(), 0)
    await rival.screenshot({ path: '.local/evidence/claimed-link.png' })
    await rival.emulateMedia({ colorScheme: 'light' })
    await rival.screenshot({ path: '.local/evidence/claimed-light.png' })
    await rival.getByRole('link', { name: 'Return to Just Maple' }).click()
    await see(rival, 'Your Space starts here')
    assert.equal(count(), before + 1)
    assert.equal(database.prepare('SELECT count(*) AS n FROM people WHERE name=?').get('Other claimant').n, 0)
    database.close()
    await rival.context().close()
    console.log('One link, two verified browsers, only the first claim persisted')
  }
}
