import assert from 'node:assert/strict'

export async function judgments({ a, b, see, shot, state }) {
  const conclusions = a.locator('jm-verdict').filter({ hasText: 'Conclusions' }).first()
  const checklist = a.locator('jm-verdict').filter({ hasText: 'Checklist revision 3' }).first()
  const saved = async () => (await state(a)).sections[0].jobs.find((j) => j.state === 'verified')
  assert.equal((await saved()).checked.accepted, false)
  await conclusions.locator('summary').click()
  const reason = 'Check the missing Viewer case before release.'
  await conclusions.getByLabel('Review notes').fill(reason)
  await conclusions.getByRole('button', { name: 'Needs changes' }).click()
  await see(a, 'Conclusions · needs changes')
  await see(a, reason)
  await checklist.locator('summary').click()
  await checklist.getByRole('button', { name: 'Accept this version' }).click()
  await see(a, 'Checklist revision 3 · accepted')
  assert.equal((await saved()).quality.accepted, false)
  assert.equal((await saved()).checked.accepted, true)
  assert.ok(!JSON.stringify(await state(b)).includes(reason))
  for (const width of [393, 1280]) {
    await a.setViewportSize({ width, height: 852 })
    await checklist.scrollIntoViewIfNeeded()
    assert.ok(await checklist.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await shot(a, 'judgments-' + width)
  }
  console.log('Negative critique private, checklist accepted separately after conflict resolution')
}

export async function shared({ a, b, send, option, see, shot }) {
  await option(b, 'Conversation')
  await send(a, 'What does the acceptance checklist currently say?')
  await see(b, 'Answer · review', 145000)
  const editor = b.locator('jm-verdict').first()
  await editor.locator('summary').click()
  assert.equal(await editor.getByRole('button', { name: 'Accept this version' }).count(), 0)
  await editor.getByLabel('Review notes').fill('Alex edit matches revision 4')
  await editor.getByRole('button', { name: 'Looks right' }).click()
  await see(a, 'Answer · reviewed')
  const owner = a.locator('jm-verdict').first()
  await owner.locator('summary').click()
  await see(a, 'Alex edit matches revision 4')
  await owner.getByRole('button', { name: 'Accept this version' }).click()
  await see(b, 'Answer · reviewed · accepted')
  await shot(b, 'shared-review')
  await owner.getByRole('button', { name: 'Withdraw acceptance' }).click()
  await editor.getByText(/Acceptance withdrawn/).waitFor()
  console.log('Editor reviewed shared answer, requester accepted and withdrew, both saw the history')
}
