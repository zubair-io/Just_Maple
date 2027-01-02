import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

export async function agentDeviceJourney(page, home) {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const agent = { home, callback: 'app.justmaple.blackmaple.preview:/device',
    state, publicKey, label: 'Trial Mac' }
  await page.goto('about:blank')
  await page.goto(home + '/#agent=' + Buffer.from(JSON.stringify(agent)).toString('base64url'))
  await page.getByRole('heading', { name: 'Connect this Mac' }).waitFor()
  if (process.env.JM_AGENT_DEVICE_SCREENSHOT)
    await page.screenshot({ path: process.env.JM_AGENT_DEVICE_SCREENSHOT })
  const finish = page.waitForResponse((r) => r.url() === home + '/auth/finish')
  await page.getByRole('button', { name: 'Verify and connect Mac' }).click()
  const result = await finish
  assert.equal(result.status(), 200)
  const { device } = await result.json()
  assert.match(device, /^[a-f0-9-]{36}$/)

  const signed = () => {
    const time = String(Date.now())
    const nonce = randomBytes(32).toString('base64url')
    const hash = createHash('sha256').update('').digest('hex')
    const signature = sign('sha256', Buffer.from(
      `JM-device-v1\n${home}\nPOST\n/device/pulse\n${time}\n${nonce}\n${hash}`,
    ), keys.privateKey).toString('base64url')
    return { 'X-JM-Device': device, 'X-JM-Time': time,
      'X-JM-Nonce': nonce, 'X-JM-Signature': signature }
  }
  const headers = signed()
  assert.equal((await fetch(home + '/device/pulse', { method: 'POST', headers })).status, 200)
  assert.equal((await fetch(home + '/device/pulse', { method: 'POST', headers })).status, 409)
  await page.goto('about:blank')
  await page.goto(home)
  await page.getByRole('button', { name: 'Options' }).click()
  await page.getByRole('button', { name: 'Signed-in devices' }).click()
  await page.getByText('Trial Mac', { exact: false }).first().waitFor()
  await page.getByRole('button', { name: 'Disconnect device' }).click()
  await page.getByRole('button', { name: 'Verify and disconnect' }).click()
  await page.getByText('Disconnected', { exact: true }).waitFor()
  assert.equal((await fetch(home + '/device/pulse', { method: 'POST', headers: signed() })).status, 401)
  console.log('Browser passkey enrollment and revocation fenced signed Mac requests')
}
