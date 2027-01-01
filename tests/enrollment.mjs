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
  let step = 0
  await page.route(
    '**/auth/finish',
    async (route) => {
      const data = route.request().postDataJSON()
      if (++step === 1) {
        const response = await route.fetch()
        assert.equal(response.status(), 200)
        assert.deepEqual(counts(), [0, 0, 0], 'Registration alone must not persist an identity')
        const competing = await post(other, 'begin', {
          kind: 'register',
          name: 'Another person',
          setup: process.env.JM_SETUP,
        })
        assert.equal(competing.status(), 409)
        await route.fulfill({ response })
      } else {
        assert.equal((await post(other, 'finish', data)).status(), 403)
        assert.deepEqual(counts(), [0, 0, 0])
        const response = await route.fetch()
        assert.equal(response.status(), 200)
        assert.deepEqual(counts(), [1, 1, 1])
        assert.equal((await post(page, 'finish', data)).status(), 401)
        assert.deepEqual(counts(), [1, 1, 1])
        database.close()
        await route.fulfill({ response })
        console.log('Atomic first owner, competing browser denied, passkey assertion bound and single-use')
      }
    },
    { times: 2 },
  )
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
  await click(rival, 'Create passkey')
  const paused = await Promise.race([held.promise, rival.waitForTimeout(8000).then(() => null)])
  assert.ok(paused, 'The other claimant should reach assertion')
  assert.equal(count(), before)
  return async () => {
    const rejected = await paused.fetch()
    assert.equal(rejected.status(), 410)
    await paused.fulfill({ response: rejected })
    await see(rival, 'Invitation no longer available')
    assert.equal(await rival.getByRole('button', { name: 'Create passkey' }).count(), 0)
    await rival.screenshot({ path: '.local/evidence/claimed-link.png' })
    await rival.emulateMedia({ colorScheme: 'light' })
    await rival.screenshot({ path: '.local/evidence/claimed-light.png' })
    await rival.getByRole('link', { name: 'Return to Just Maple' }).click()
    await see(rival, 'Welcome back')
    assert.equal(count(), before + 1)
    assert.equal(database.prepare('SELECT count(*) AS n FROM people WHERE name=?').get('Other claimant').n, 0)
    database.close()
    await rival.context().close()
    console.log('One link, two verified browsers, only the first claim persisted')
  }
}
