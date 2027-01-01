import assert from 'node:assert/strict'

export async function changes({ a, b, send, click, see, state, shot, option }) {
  const reader = await state(b)
  assert.equal(reader.person.model, null)
  const space = reader.sections.find((s) => s.name === 'Notebooks').id
  const spent = async () => (await state(a)).sections.find((s) => s.id === space).budget.actual
  const before = await spent()
  await option(b, 'Conversation')
  await click(b, 'Ask privately')
  await see(b, 'Space allowance')
  await send(b, 'What changed?')
  await see(b, 'Recent document changes in Notebooks')
  const list = (await state(b)).sections[0].jobs.find((j) => j.kind === 'changes')
  assert.equal(list.source, space)
  assert.deepEqual(
    list.changes.map((r) => r.revision),
    [4, 3, 2, 1],
  )
  assert.equal(list.changes[1].author, 'Alex')
  assert.equal(await spent(), before)
  await b.locator('jm-changes').scrollIntoViewIfNeeded()
  await shot(b, 'change-list')
  await b.locator('jm-changes summary').nth(1).click()
  await b.locator('jm-changes details[open]').getByText(/Added/).waitFor()
  await b.locator('jm-changes summary').nth(1).click()
  await click(b, 'Follow up')
  await see(b, 'Space allowance')
  await shot(b, 'change-reader')
  await send(b, 'Expand the second result. Start with the revision number and describe the added tasks.')
  await see(b, 'Based on an older revision', 145000)
  const answer = (await state(b)).sections[0].jobs.find((j) => j.kind === 'answer')
  assert.equal(answer.source, space)
  assert.equal(answer.state, 'ready')
  assert.match(answer.detail, /\b3\b/)
  assert.equal(answer.usage.sources[0].id, list.id)
  assert.equal((await spent()) - before, answer.usage.input + answer.usage.output)
  assert.doesNotMatch(JSON.stringify(await state(a)), /Expand the second result|What changed\?/)
  await b
    .getByText('Based on an older revision', { exact: false })
    .evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(b, 'change-answer')
  console.log(
    'No personal model. Four changes read without a call. Space paid for one private explanation of revision 3.',
  )
}
