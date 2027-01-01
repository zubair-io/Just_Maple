import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'

export async function nativeJourney(page, home) {
  const child = spawn('.local/native-trial', [home], { stdio: ['pipe', 'pipe', 'inherit'] })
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
    const result = page.waitForResponse((r) => r.url() === home + '/auth/finish')
    await click('Verify with a passkey')
    const response = await result
    assert.equal(response.status(), 200)
    assert.equal(await response.headerValue('set-cookie'), null)
    const values = await response.json()
    assert.deepEqual(Object.keys(values).sort(), ['code', 'state'])
    child.stdin.write('app.justmaple.blackmaple:/session?' + new URLSearchParams(values) + '\n')
    assert.equal(await read(), 'signed in')
    await page.goto('about:blank')
    await page.goto(home)
    await click('Options')
    await click('Signed-in devices')
    await page.getByText('Apple app', { exact: false }).first().waitFor()
    await page.screenshot({ path: '.local/evidence/devices.png' })
    await click('Sign out session')
    await page.getByRole('button', { name: 'Sign out session' }).waitFor({ state: 'hidden' })
    child.stdin.write('check\n')
    assert.equal(await read(), 'revoked')
    console.log('Swift signed in through WebAuthn, refused replay, and lost access after session revocation')
    await page.reload()
    await page.getByText('Zubair’s Space').first().waitFor()
  } finally {
    child.kill()
  }
}
