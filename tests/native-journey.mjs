import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'

export async function nativeJourney(page, home) {
  const provider =
    process.env.JM_NATIVE_PROVIDER === '1'
      ? createServer((req, res) => {
          res.setHeader('Content-Type', 'application/json')
          if (req.url === '/stall/models') res.write('{"data":')
          else if (req.url === '/v1/models' && req.headers.authorization === 'Bearer native-valid')
            res.end(JSON.stringify({ data: [{ id: 'native-test-model' }] }))
          else {
            res.statusCode = 401
            res.end('{}')
          }
        })
      : null
  if (provider) await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve))
  const providerURL = provider ? 'http://127.0.0.1:' + provider.address().port : ''
  const child = spawn(
    process.env.JM_PREVIEW === '1' ? '.local/native-preview' : '.local/native-trial',
    [home, providerURL],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const read = async () => {
    const line = await lines.next()
    assert.equal(line.done, false)
    return line.value
  }
  const click = async (name) => page.getByRole('button', { name, exact: true }).click()
  try {
    const launch = await read()
    assert.equal(new URL(launch).origin, home)
    await page.goto('about:blank')
    await page.goto(launch)
    // Keep this observer attached until the page closes. Detaching also resets virtual WebAuthn.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.enable')
    const navigation = new Promise((resolve) =>
      cdp.on('Page.frameRequestedNavigation', (event) => {
        if (event.url.startsWith('app.justmaple.')) resolve(event.url)
      }),
    )
    const result = page.waitForResponse((r) => r.url() === home + '/auth/finish')
    await click('Verify with a passkey')
    const response = await result
    assert.equal(response.status(), 200)
    assert.equal(await response.headerValue('set-cookie'), null)
    const values = await response.json()
    assert.deepEqual(Object.keys(values).sort(), ['code', 'state'])
    const callback =
      process.env.JM_PREVIEW === '1'
        ? 'app.justmaple.blackmaple.preview:/session'
        : 'app.justmaple.blackmaple:/session'
    const payload = new URLSearchParams(new URL(launch).hash.slice(1)).get('native')
    assert.equal(JSON.parse(Buffer.from(payload, 'base64url').toString()).callback, callback)
    const returned = await Promise.race([navigation, page.waitForTimeout(4000).then(() => null)])
    assert.ok(
      returned === callback + '?' + new URLSearchParams(values),
      'The web app must navigate to the exact registered callback',
    )
    child.stdin.write(returned + '\n')
    if (process.env.JM_NATIVE_PROVIDER === '1')
      assert.equal(await read(), 'WebKit provider timeout, rejected key and retry recovered')
    assert.equal(await read(), 'signed in')
    await page.goto('about:blank')
    await page.goto(home)
    await click('Options')
    await click('Signed-in devices')
    await page.getByText('Apple app', { exact: false }).first().waitFor()
    await page.screenshot({ path: '.local/evidence/devices.png' })
    const revocation = page.waitForResponse((r) => r.url() === home + '/auth/finish')
    await click('Sign out session')
    assert.equal((await revocation).status(), 200)
    await page.getByRole('button', { name: 'Sign out session' }).waitFor({ state: 'hidden' })
    child.stdin.write('check\n')
    assert.equal(await read(), 'revoked')
    console.log('Swift signed in through WebAuthn, refused replay, and lost access after session revocation')
    await page.reload()
    await page.getByText('Zubair’s Space').first().waitFor()
  } finally {
    child.kill()
    if (provider) {
      provider.closeAllConnections()
      await new Promise((resolve) => provider.close(resolve))
    }
  }
}
