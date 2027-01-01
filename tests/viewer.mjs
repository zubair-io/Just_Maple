import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
export async function trial({ a, b, nav, option, click, see, field, shot, send }) {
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
  const dir = process.env.JM_DATA
  const before = await space(b)
  const stale = () =>
    post(b, 'command', {
      action: 'save',
      key: crypto.randomUUID(),
      scope: before.id,
      epoch: before.epoch,
      base: 0,
      title: 'Unwanted',
      body: 'stale',
    })
  await option(a, 'Models')
  await field(a, 'Daily reads per Viewer', '1')
  await click(a, 'Set reads')
  await see(a, '1 private model read per Viewer')
  await option(a, 'People')
  await nav(b, 'Notebooks')
  await send(b, 'Name the checklist in two words.')
  await b.waitForTimeout(200)
  for (let i = 0; i < 600 && !existsSync(dir + '/started'); i++) await b.waitForTimeout(200)
  assert.ok(existsSync(dir + '/started'))
  await click(a, 'Make Viewer')
  await see(a, 'Make Editor')
  writeFileSync(dir + '/release', '')
  await nav(b, 'Notebooks')
  await see(b, '1 of 1 private model read')
  assert.equal(await b.getByText('Retry', { exact: true }).count(), 0)
  assert.equal((await space(a)).jobs[0].state, 'blocked')
  assert.ok((await stale()).status >= 400)
  console.log('Demotion blocked the in-flight Editor job and stale write')
  await send(b, 'Quote the first line of the document body verbatim. Omit the title.')
  const privateJobs = async () => (await post(b, 'state')).data.sections[0].jobs
  for (let i = 0; i < 600; i++) {
    const job = (await privateJobs())[0]
    if (job && !['queued', 'running'].includes(job.state)) {
      assert.match(job.detail, /original heading/i)
      break
    }
    await b.waitForTimeout(200)
  }
  assert.equal((await privateJobs())[0].state, 'ready')
  await nav(b, 'Notebooks')
  await see(b, '0 of 1 private model read')
  await shot(b, 'viewer-quota')
  await send(b, 'Read the checklist again.')
  await see(b, 'Daily Viewer limit reached', 30000)
  assert.equal((await space(a)).viewerReads, undefined)
  assert.equal((await space(a)).jobs.length, 1)
  assert.equal((await space(a)).jobs[0].state, 'blocked')
  assert.equal((await space(a)).messages.length, 1)
  await nav(b, 'Notebooks')
  await option(b, 'Memory')
  await field(b, 'Search this Space', 'Original')
  await click(b, 'Search')
  await see(b, 'Original heading')
  await option(b, 'Documents')
  await b.getByText('Acceptance checklist').first().click()
  const content = b.getByLabel('Document text')
  assert.equal(await content.inputValue(), 'Original heading')
  assert.equal(await content.isEditable(), false)
  await click(b, 'Close document')
  console.log('Private model answer, quota exhaustion and continued search and reading verified')
  await option(b, 'People')
  await click(b, 'Leave space')
  await a.getByRole('button', { name: 'Make Editor', exact: true }).waitFor({ state: 'detached' })
  await see(a, 'Create link')
  for (let i = 0; i < 50 && (await space(b)); i++) await b.waitForTimeout(100)
  assert.equal(await space(b), undefined)
  await a.getByLabel('Role', { exact: true }).selectOption('editor')
  await click(a, 'Create link')
  const link = await a.getByLabel('Invitation link').inputValue()
  await b.goto('about:blank')
  await b.goto(link)
  await click(b, 'Use existing passkey and request access')
  await click(a, 'Confirm Alex')
  await see(a, 'Make Viewer')
  assert.equal((await space(b)).role, 'editor')
  assert.ok((await stale()).status >= 400)
  assert.equal((await privateJobs()).filter((j) => j.source === before.id).length, 0)
  await click(a, 'Make Viewer')
  await see(a, 'Make Editor')
  assert.equal((await space(b)).viewerReads.remaining, 0)
  console.log('Rejoin rejected stale writes, retained usage and did not restore old private work')
}
