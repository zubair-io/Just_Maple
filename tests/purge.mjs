import assert from 'node:assert/strict'
import { pause } from './recovery.mjs'

export async function trial({ a, b, nav, option, click, see, field, shot, send, model }) {
  const post = (p, path, body = {}) =>
    p.evaluate(
      async ({ path, body }) => {
        const r = await fetch('/' + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        return { status: r.status, data: await r.json() }
      },
      { path, body },
    )
  const state = async (p) => (await post(p, 'state')).data
  const space = (await state(a)).sections.find((s) => s.name === 'Notebooks')
  const doc = space.docs[0].id
  await nav(b, 'Notebooks')
  await send(b, 'What is the heading of the checklist? Quote the first line of its body verbatim.')
  await see(b, 'Just Maple · ready', 145000)
  await option(b, 'Documents')
  await b.getByText('Acceptance checklist').first().click()
  assert.equal(await b.getByLabel('Document text').inputValue(), 'Original heading')
  await option(a, 'Conversation')
  await send(a, 'Remember the code Violet721')
  await a.getByText('Just Maple · ready', { exact: true }).nth(1).waitFor({ timeout: 145000 })
  const before = (await state(a)).sections.find((s) => s.id === space.id)
  assert.ok(before.jobs.find((j) => j.prompt.includes('Violet721') && j.state === 'ready' && j.usage.output))
  await see(a, 'Violet721')
  const deny = await post(b, 'purge/preview', {
    scope: space.id,
    epoch: space.epoch,
    kind: 'revision',
    ref: doc,
    version: 1,
  })
  assert.equal(deny.status, 403)
  await option(a, 'Memory')
  await field(a, 'New decision', 'Remember the code Violet721')
  await click(a, 'Remember')
  await see(a, 'Correct')
  await option(a, 'Conversation')
  const row = a.locator('article').filter({ hasText: 'Violet721' })
  await row.locator('summary').click()
  await row.getByRole('button', { name: 'Remove message…' }).click()
  await see(a, 'Verify and remove permanently')
  await click(a, 'Cancel')
  await see(a, 'Violet721')
  await pause(a, 'snapshot')
  await row.getByRole('button', { name: 'Remove message…' }).click()
  await see(a, 'Also remove 1 identical copy')
  assert.equal(await a.getByRole('button', { name: 'Verify and remove permanently' }).isEnabled(), false)
  await a.getByRole('checkbox', { name: /Also remove/ }).check()
  await shot(a, 'remove-copies')
  const finish = a.waitForRequest((r) => r.url().endsWith('/purge'))
  await click(a, 'Verify and remove permanently')
  await see(a, 'Content removed')
  const spent = await finish
  assert.equal((await post(a, new URL(spent.url()).pathname.slice(1), spent.postDataJSON())).status, 403)
  await b.getByLabel('Document text').waitFor({ state: 'detached' })
  await nav(b, 'Notebooks')
  await option(b, 'Documents')
  await b.getByText('Acceptance checklist').first().click()
  assert.equal(await b.getByLabel('Document text').inputValue(), 'Original heading')
  await option(a, 'Documents')
  await a.getByText('Acceptance checklist').first().click()
  await click(a, 'Remove revision…')
  await see(a, 'Verify and remove permanently')
  await shot(a, 'remove-revision')
  await click(a, 'Verify and remove permanently')
  await a.getByLabel('Document text').waitFor({ state: 'detached' })
  await b.getByLabel('Document text').waitFor({ state: 'detached' })
  console.log('Fresh passkey confirmation removed both records and closed the remote editor')
  const verify = async () => {
    for (const p of [a, b]) {
      assert.doesNotMatch(JSON.stringify(await state(p)), /Violet721|Original heading/)
      const r = await post(p, 'doc', { id: doc })
      assert.equal(r.data.removed, true)
      assert.equal(r.data.body, '')
      for (const q of ['Violet721', 'Original heading'])
        assert.deepEqual((await post(p, 'search', { scope: space.id, q })).data, [])
    }
  }
  await verify()
  await pause(a, 'erased')
  for (const [p, name] of [
    [a, 'Zubair'],
    [b, 'Alex'],
  ]) {
    assert.equal((await state(p)).person, undefined)
    await p.reload()
    await click(p, 'Sign in with a passkey')
    await see(p, name + '’s Space')
  }
  await verify()
  await nav(a, 'Notebooks')
  await see(a, 'Content removed')
  await option(a, 'Models')
  await a.getByText(model, { exact: true }).click()
  await see(a, 'Local Ollama · ' + model)
  await option(a, 'Conversation')
  await send(a, 'What was the checklist text and code? Say unknown if missing.')
  await see(a, 'Just Maple · ready', 145000)
  await verify()
  const restored = (await state(a)).sections.find((s) => s.id === space.id)
  assert.equal(restored.jobs.length, 1)
  assert.deepEqual(restored.jobs[0].usage.sources, [])
  await option(a, 'Documents')
  await a.getByText('Acceptance checklist').first().click()
  await see(a, 'Content removed')
  await field(a, 'Document text', 'A new beginning')
  await click(a, 'Save document')
  await see(a, 'Revision 2')
  console.log(
    'Restored both sessions, checked search and model response, saved a new revision without rollback',
  )
}
