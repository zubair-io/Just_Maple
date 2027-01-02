import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'

// Creates two isolated pilot identities. Never point this at a populated Space:
// the script owns only the Space and Notebook it creates.
const origin = process.env.JM_TEST_ORIGIN
const address = origin && new URL(origin)
assert.ok(address && (address.protocol === 'https:' ||
  (address.protocol === 'http:' && address.hostname === 'localhost')),
  'Set JM_TEST_ORIGIN to the hosted HTTPS origin or a disposable localhost server')
assert.equal(process.env.JM_TEST_WRITE, 'create-two-test-accounts',
  'Set JM_TEST_WRITE=create-two-test-accounts to permit synthetic pilot records')
const suffix = randomUUID().slice(0, 8)
const ownerName = `Notebook test owner ${suffix}`
const memberName = `Notebook test member ${suffix}`
const spaceName = `Notebook test ${suffix}`
const firstText = `A shared pilot page ${suffix}`
const secondText = `Second member edit ${suffix}`
const ownerText = `Owner draft ${suffix}`

const browser = await chromium.launch()
async function person(size) {
  const page = await browser.newPage({ viewport: size })
  page.setDefaultTimeout(15000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  return page
}
async function openNotebook(page) {
  await page.getByRole('button', { name: new RegExp(spaceName) }).first().click()
  await page.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await page.getByRole('button', { name: 'Pilot notes' }).click()
  await page.getByRole('button', { name: 'Shared page' }).click()
}
const owner = await person({ width: 1280, height: 800 })
let member
try {
  await owner.goto(origin)
  await owner.getByLabel('Your name').fill(ownerName)
  await owner.getByRole('button', { name: 'Create account with passkey' }).click()
  await owner.getByRole('button', { name: 'Continue without a model' }).click()
  await owner.getByRole('button', { name: 'New space', exact: true }).click()
  await owner.getByLabel('Space name').fill(spaceName)
  await owner.getByRole('button', { name: 'Create space', exact: true }).click()
  await owner.getByRole('button', { name: 'Notebooks', exact: true }).first().click()
  await owner.getByLabel('New notebook').fill('Pilot notes')
  const createdBook = owner.waitForResponse((response) => response.url().endsWith('/notebooks') &&
    response.request().postDataJSON()?.action === 'create')
  await owner.getByRole('button', { name: 'Create notebook' }).click()
  const created = await createdBook
  assert.equal(created.status(), 200, `Hosted notebook creation: ${created.status()} ${JSON.stringify(await created.json())}`)
  try { await owner.getByRole('button', { name: 'New page' }).click() }
  catch (error) {
    console.error('Notebook creation UI:', (await owner.locator('body').innerText()).slice(0, 1400))
    throw error
  }
  await owner.getByLabel('Page title').fill('Shared page')
  await owner.getByRole('textbox', { name: 'Notebook page body' }).fill(firstText)
  const firstSave = owner.waitForResponse((response) => response.url().endsWith('/notebooks') &&
    response.request().postDataJSON()?.action === 'save')
  await owner.getByRole('button', { name: 'Save page' }).click()
  const saved = await firstSave
  assert.equal(saved.status(), 200, `First hosted save: ${saved.status()} ${JSON.stringify(await saved.json())}`)
  try { await owner.getByRole('status', { name: 'Saved revision 1 of 1' }).waitFor() }
  catch (error) {
    console.error('First save UI:', (await owner.locator('body').innerText()).slice(0, 1400))
    throw error
  }
  await owner.getByRole('button', { name: 'Close page' }).click()
  await owner.getByRole('button', { name: 'People', exact: true }).click()
  await owner.getByLabel('Role', { exact: true }).selectOption('editor')
  await owner.getByRole('button', { name: 'Create link' }).click()
  const link = await owner.getByLabel('Invitation link').inputValue()
  assert.ok(link.startsWith(origin), 'Invitation stays on the hosted origin')

  member = await person({ width: 393, height: 852 })
  await member.goto(link)
  await member.getByLabel('Your name').fill(memberName)
  await member.getByRole('button', { name: 'Create account with passkey' }).click()
  await member.getByText('Waiting for Space owner approval').waitFor()
  await owner.getByRole('button', { name: `Confirm ${memberName}` }).click()
  await member.getByRole('button', { name: 'Continue without a model' }).click()
  await openNotebook(member)
  await member.getByRole('textbox', { name: 'Notebook page body' }).getByText(firstText).waitFor()
  await member.screenshot({ path: 'docs/evidence/hosted-notebook-phone.png' })
  const oldGrant = await member.evaluate(async (spaceName) => {
    const post = async (body) => fetch('/notebooks', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const state = await (await fetch('/state', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()
    const space = state.sections.find((entry) => entry.name === spaceName)
    const books = await (await post({ action: 'list', scope: space.id, epoch: space.epoch })).json()
    return { scope: space.id, epoch: space.epoch, page: books[0].pages[0].id }
  }, spaceName)

  await openNotebook(owner)
  await owner.getByRole('textbox', { name: 'Notebook page body' }).fill(ownerText)
  await member.getByRole('textbox', { name: 'Notebook page body' }).fill(secondText)
  await member.getByRole('button', { name: 'Save page' }).click()
  await member.getByRole('status', { name: 'Saved revision 2 of 2' }).waitFor()
  await owner.getByText('Another member saved revision 2').waitFor()
  assert.equal(await owner.getByRole('button', { name: 'Save page' }).isDisabled(), true)
  await owner.getByRole('textbox', { name: 'Notebook page body' }).getByText(ownerText).waitFor()
  await owner.getByRole('region', { name: 'Compare page versions' }).getByText(secondText).waitFor()
  await owner.getByRole('button', { name: 'Combine both versions for review' }).click()
  await owner.getByRole('textbox', { name: 'Notebook page body' }).getByText(ownerText).waitFor()
  await owner.getByRole('textbox', { name: 'Notebook page body' }).getByText(secondText).waitFor()
  await owner.getByRole('button', { name: 'Save page' }).click()
  await owner.getByRole('status', { name: 'Saved revision 3 of 3' }).waitFor()
  await member.getByRole('status', { name: 'Saved revision 3 of 3' }).waitFor()

  await owner.getByRole('button', { name: 'Close page' }).click()
  await owner.getByRole('button', { name: 'People', exact: true }).click()
  await owner.getByRole('button', { name: 'Remove', exact: true }).click()
  await member.reload()
  await member.getByRole('button', { name: new RegExp(spaceName) }).waitFor({ state: 'detached' })
  assert.equal(await member.getByRole('textbox', { name: 'Notebook page body' }).count(), 0)
  const denied = await member.evaluate(async ({ scope, epoch, page }) => {
    const response = await fetch('/notebooks', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'read', scope, epoch, page }) })
    return response.status
  }, oldGrant)
  assert.equal(denied, 404, 'Revoked member cannot read the old page through the API')
  console.log(JSON.stringify({ origin, revision: 3, space: spaceName,
    checks: ['two passkeys', 'invitation approval', 'phone read', 'conflict preserved', 'revocation'] }))
} finally {
  await browser.close()
}
