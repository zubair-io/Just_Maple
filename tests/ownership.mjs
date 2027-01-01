import assert from 'node:assert/strict'
export async function ownership({ a, b, click, see, nav, option, shot, model }) {
  const post = (page, path, body = {}) =>
    page.evaluate(
      async ({ path, body }) => {
        const r = await fetch('/' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        return { status: r.status, data: await r.json() }
      },
      { path, body },
    )
  const space = async (p) => (await post(p, 'state')).data.sections.find((s) => s.name === 'Notebooks')
  const before = await space(a)
  const owner = before.members.find((m) => m.role === 'owner').id
  const editor = before.members.find((m) => m.role === 'editor').id
  const cmd = (p, action, props = {}) =>
    post(p, 'command', { key: crypto.randomUUID(), scope: before.id, action, ...props })
  for (const action of ['leave', 'role'])
    assert.ok((await cmd(a, action, { person: owner, role: 'remove' })).status >= 400)
  assert.ok((await cmd(b, 'role', { person: editor, role: 'owner' })).status >= 400)
  const request = { scope: before.id, epoch: before.epoch, recipient: editor }
  assert.equal((await post(b, 'transfer/begin', request)).status, 403)
  assert.equal((await post(a, 'transfer/begin', request)).status, 200)
  await nav(b, 'Notebooks')
  await option(b, 'People')
  await a.getByText('Transfer ownership to Alex').click()
  await click(a, 'Offer ownership to Alex')
  await see(b, 'Accept ownership')
  const first = (await space(b)).transfer
  assert.equal((await space(a)).role, 'owner')
  await click(a, 'Make Viewer')
  await see(a, 'Make Editor')
  assert.equal((await space(b)).transfer, null)
  assert.ok((await post(b, 'transfer/begin', { ...request, offer: first.id })).status >= 400)
  await b.getByText('Accept ownership').waitFor({ state: 'hidden' })
  await click(a, 'Make Editor')
  await a.getByText('Transfer ownership to Alex').click()
  await click(a, 'Offer ownership to Alex')
  await see(b, 'Accept ownership')
  await click(b, 'Decline offer')
  await b.getByText('Accept ownership').waitFor({ state: 'hidden' })
  await see(a, 'Transfer ownership to Alex')
  await a.getByText('Transfer ownership to Alex').click()
  await click(a, 'Offer ownership to Alex')
  await see(b, 'Accept ownership')
  await shot(b, 'ownership')
  assert.equal((await cmd(a, 'invite', { role: 'viewer' })).status, 200)
  assert.equal((await space(a)).invitations.length, 1)
  let approval
  b.on('request', (r) => {
    if (r.url().endsWith('/transfer/finish')) approval = r.postDataJSON()
  })
  await click(b, 'Accept ownership')
  await see(b, 'Invite someone')
  assert.ok(approval)
  assert.ok((await post(b, 'transfer/finish', approval)).status >= 400)
  const after = await space(b)
  assert.equal(after.role, 'owner')
  assert.equal(after.model, null)
  assert.equal(after.budget.limit, before.budget.limit)
  assert.equal(after.invitations.length, 0)
  assert.equal((await space(a)).role, 'editor')
  assert.ok((await cmd(a, 'model', { model })).status >= 400)
  await b.getByText('Transfer ownership to Zubair').click()
  await click(b, 'Offer ownership to Zubair')
  await see(a, 'Accept ownership')
  await click(a, 'Accept ownership')
  await see(a, 'Invite someone')
  assert.equal((await space(a)).model, null)
  assert.equal((await cmd(a, 'model', { model })).status, 200)
  await click(b, 'Nav')
  console.log('Ownership passed both ways with fresh passkeys, stale approval rejected, model rebound')
}
