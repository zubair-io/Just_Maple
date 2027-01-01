import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'

export async function archive({ a, b, nav, option, click, see, shot, job }) {
  const post = async (page, path, body = {}) =>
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
  const current = async () => {
    const { sections } = (await post(a, 'state')).data
    return {
      space: sections.find((s) => s.id === job.target),
      review: sections[0].jobs.find((j) => j.id === job.id),
    }
  }
  const cmd = (page, action, args = {}) =>
    post(page, 'command', { key: randomUUID(), scope: job.target, action, ...args })
  const { space, review } = await current()
  assert.equal(review.state, 'waiting')
  const share = {
    id: job.id,
    generation: review.generation,
    scope: review.scope,
    anchors: [review.findings[0].anchor],
  }
  const doc = space.docs[0]
  const read = async () => (await post(b, 'doc', { id: doc.id })).data
  assert.equal((await read()).body, 'Alex edit')
  await nav(a, 'Notebooks')
  await option(a, 'People')
  await click(a, 'Create link')
  await a.getByLabel('Invitation link').waitFor()
  await click(a, 'Archive')
  await see(a, 'This Space is read-only')
  assert.equal(await a.getByRole('button', { name: 'Make Viewer' }).count(), 0)
  const archived = await current()
  assert.equal(archived.space.archived, 1)
  assert.equal(archived.space.invitations.length, 0)
  assert.equal(archived.review.state, 'blocked')
  assert.equal((await cmd(a, 'archive', { epoch: space.epoch })).status, 409)
  assert.equal((await cmd(b, 'unarchive', { epoch: archived.space.epoch })).status, 403)
  assert.equal(
    (await cmd(b, 'save', { id: doc.id, base: doc.head, title: doc.title, body: 'unexpected' })).status,
    409,
  )
  assert.equal((await cmd(a, 'share', share)).status, 409)
  assert.equal((await read()).body, 'Alex edit')
  await shot(a, 'archived')
  await click(a, 'Restore')
  await see(a, 'Invite someone')
  assert.equal((await cmd(a, 'share', share)).status, 409)
  assert.equal((await cmd(a, 'archive', { epoch: space.epoch })).status, 409)
  const dir = process.env.JM_DATA
  writeFileSync(dir + '/restart', '')
  for (let i = 0; i < 100 && !existsSync(dir + '/restarted'); i++) await a.waitForTimeout(150)
  assert.ok(existsSync(dir + '/restarted'))
  await a.reload()
  await see(a, 'Zubair’s Space')
  const after = await current()
  assert.equal(after.space.archived, 0)
  const delayed = { id: doc.id, base: doc.head, title: doc.title, body: 'Before archive' }
  assert.equal((await cmd(b, 'save', { ...delayed, epoch: space.epoch })).status, 409)
  assert.equal((await cmd(b, 'save', delayed)).status, 409)
  assert.equal(after.space.invitations.length, 0)
  assert.equal(after.review.state, 'blocked')
  assert.equal(after.review.generation, archived.review.generation)
  assert.equal((await cmd(a, 'share', share)).status, 409)
  assert.equal((await read()).body, 'Alex edit')
  assert.equal(after.space.docs[0].head, doc.head)
  assert.equal(
    (await cmd(b, 'save', { ...delayed, body: 'Fresh edit', epoch: after.space.epoch })).status,
    200,
  )
  assert.equal((await read()).body, 'Fresh edit')
  console.log(
    'X02 passed. Archive stopped approval and expired links. Restore and restart preserved the edit without replay.',
  )
}
