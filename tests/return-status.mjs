import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'

export async function returning({ a, b, approved, click, see, send, shot, url, errors }) {
  const owner = a.context()
  await a.close()
  assert.equal(owner.pages().length, 0)
  await see(b, 'Zubair requested these additions to revision 2')
  await see(b, 'Resolve edit · revision 3')
  await shot(b, 'handoff-editor')
  await click(b, 'Apply to current revision')
  await see(b, 'Revision 4')
  await b.getByText('Acceptance checklist').first().click()
  const expected = 'Alex edit\n\n' + approved.map((item) => '- [ ] ' + item).join('\n')
  assert.equal(await b.getByLabel('Document text').inputValue(), expected)
  await b.getByLabel('Document text').fill('Newer edit after the handoff')
  await click(b, 'Save document')
  await see(b, 'Revision 5')
  console.log('Requester closed. Editor saved the approved subset as revision 4 and edited again.')
  const dir = process.env.JM_DATA
  assert.equal(process.env.JM_RESTART, '1')
  writeFileSync(dir + '/restart', '')
  for (let i = 0; i < 100 && !existsSync(dir + '/restarted'); i++) await b.waitForTimeout(150)
  assert.ok(existsSync(dir + '/restarted'))
  const page = await owner.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(6500)
  await page.goto(url)
  await see(page, 'Zubair’s Space')
  const get = () =>
    page.evaluate(
      async () =>
        (
          await (
            await fetch('/state', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: '{}',
            })
          ).json()
        ).sections[0],
    )
  const before = await get()
  await send(page, 'Where are we?')
  const cards = page.locator('[aria-label="Work status"]')
  const result = cards.nth(1)
  await result.waitFor()
  await cards
    .first()
    .getByText(/It was running|It was waiting/)
    .waitFor()
  assert.equal(await cards.first().getByRole('button').count(), 0)
  const after = await get()
  assert.equal(after.messages.length, before.messages.length + 1)
  assert.equal(after.messages.at(-1).text, 'Where are we?')
  assert.equal(after.jobs.length, before.jobs.length)
  await result.getByText(/Alex saved 3 approved items/).waitFor()
  await result.getByText(/Zubair requested/).waitFor()
  await result.getByText(/revision 5 is newer/i).waitFor()
  await result.getByText(/conclusions unreviewed/i).waitFor()
  for (const width of [1280, 393]) {
    await page.setViewportSize({ width, height: 852 })
    await result.scrollIntoViewIfNeeded()
    assert.ok(await result.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await shot(page, 'returned-' + width)
  }
  await result.getByRole('button', { name: 'Open revision 4' }).click()
  await see(page, 'Revision 4')
  const body = page.getByLabel('Document text')
  assert.equal(await body.inputValue(), expected)
  assert.equal(await body.isEditable(), false)
  await click(page, 'Latest')
  await see(page, 'Revision 5')
  assert.equal(await body.inputValue(), 'Newer edit after the handoff')
  console.log(
    'PASS: after restart status identified both actors, historical evidence and the newer head without another job',
  )
}
