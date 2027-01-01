import assert from 'node:assert/strict'
export async function choice({ a, b, click, see, shot, send, nav, state, field }) {
  await click(a, 'Nav')
  await click(a, 'New space')
  await field(a, 'Space name', 'Notebooks')
  await click(a, 'flag')
  await click(a, 'Create space')
  await see(a, 'Connect a model')
  await click(a, 'Nav')
  const initial = (await state(a)).sections
  const target = initial.find((s) => s.name === 'Notebooks' && !s.docs.length)
  assert.ok(target)
  await send(a, 'Review Maple and put missing tests in Notebooks')
  await see(a, 'Where should the findings go?')
  assert.equal((await state(a)).sections[0].jobs.length, initial[0].jobs.length)
  await a.locator('button.row').filter({ hasText: 'No documents' }).click()
  await see(a, 'Share selected with Notebooks', 145000)
  const pending = (await state(a)).sections[0].jobs.find((j) => j.state === 'waiting')
  assert.equal(pending.target, target.id)
  assert.equal((await state(a)).sections.find((s) => s.id === target.id).docs.length, 0)
  await click(a, 'Keep private')
  await a.getByRole('button', { name: 'Keep private' }).waitFor({ state: 'hidden' })
  console.log('Chose the duplicate destination before Muse ran. No findings published before approval.')
  await click(a, 'Nav')
  await click(a, 'New space')
  await field(a, 'Space name', 'Maple')
  await click(a, 'flag')
  await click(a, 'Create space')
  await see(a, 'Connect a model')
  await click(a, 'Nav')
  await a.setViewportSize({ width: 393, height: 852 })
  await a.emulateMedia({ colorScheme: 'light' })
  const before = (await state(a)).sections
  const duplicates = before.filter((s) => s.name === 'Maple')
  assert.equal(duplicates.length, 2)
  const prompt = 'How many documents in Maple?'
  await send(a, prompt)
  await see(a, 'Which Space should I read?')
  assert.deepEqual(
    (await state(a)).sections.map((s) => s.jobs.length),
    before.map((s) => s.jobs.length),
  )
  assert.equal((await state(a)).sections[0].messages.length, before[0].messages.length)
  assert.doesNotMatch(JSON.stringify(await state(b)), /How many documents in Maple/)
  await shot(a, 'choice')
  await a.reload()
  await see(a, 'Choose a Space')
  await a.locator('.stn').filter({ hasText: 'Choose a Space' }).first().click()
  await see(a, 'Which Space should I read?')
  const pick = a.locator('button.row').filter({ hasText: 'No documents' })
  await pick.focus()
  await a.keyboard.press('Enter')
  await see(a, 'Maple has 0 documents.')
  const messages = (await state(a)).sections[0].messages
  assert.equal(messages.length, before[0].messages.length + 1)
  assert.equal(messages.at(-1).text, prompt)
  await send(a, 'Review Maple and put missing tests in Notebooks')
  await see(a, 'Which Space should I read?')
  await click(a, 'Cancel request')
  await a.getByText('Which Space should I read?').waitFor({ state: 'hidden' })
  assert.deepEqual(
    (await state(a)).sections.map((s) => s.jobs.length),
    before.map((s) => s.jobs.length),
  )
  await a.setViewportSize({ width: 1280, height: 852 })
  await a.emulateMedia({ colorScheme: 'dark' })
  await nav(a, 'Notebooks')
  console.log(
    'Duplicate names asked once, survived reload, keyboard selected empty Space and cancellation started no job',
  )
}
