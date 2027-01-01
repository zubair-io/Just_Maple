import assert from 'node:assert/strict'
const get = (p, path) =>
  p.evaluate(async (path) => {
    const response = await fetch(path)
    return { status: response.status, body: await response.json() }
  }, path)
const check = async (p, selector) => {
  const panel = p.locator(selector).first()
  await panel.locator('summary').click()
  await panel.getByText(/approved 3 items/).waitFor()
  const text = (await panel.innerText()).replace(/\s+/g, ' ')
  assert.match(text, /Alex saved revision 3/)
  assert.doesNotMatch(text, / \./)
  return text
}
export async function why({ a, b, state, job, shot, click, option }) {
  const privatePath = '/work/' + job.id + '/why'
  const shared = (await state(b)).sections.find((s) => s.id === job.target)
  const message = shared.messages.find((m) => m.transferred)
  assert.ok(message)
  const publicPath = '/messages/' + message.id + '/why'
  const proof = await get(b, publicPath)
  assert.deepEqual(proof, {
    status: 200,
    body: { verified: true, requester: 'Zubair', savedBy: 'Alex', version: 3, base: 2, count: 3 },
  })
  assert.deepEqual(await get(a, publicPath), proof)
  assert.equal((await get(b, privatePath)).status, 404)
  assert.equal((await get(a, privatePath)).body.source, 'Maple')
  for (const hidden of [job.id, job.source, job.prompt, 'JK-774'])
    assert.ok(!JSON.stringify(shared).includes(hidden))
  const sender = await check(a, 'jm-why')
  assert.match(sender, /from Maple for Notebooks/)
  await shot(a, 'why-requester')
  const local = await check(b, '.doc jm-why')
  assert.doesNotMatch(local, /from Maple|JK-774|tokens|local price/i)
  await shot(b, 'why-editor')
  await click(b, 'Close document')
  await option(b, 'Conversation')
  const chat = await check(b, 'jm-why')
  assert.equal(chat, local)
  await option(b, 'Documents')
  await b.getByText('Acceptance checklist').first().click()
  console.log(
    'X03 passed. Both transfer explanations checked. Receiver denied private work and shown only destination evidence.',
  )
  return async () => assert.equal((await get(b, publicPath)).status, 404)
}
