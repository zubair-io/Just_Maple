import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

export async function trial({ a, b, nav, click, see, send }) {
  const db = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  const post = (path, body = {}) =>
    b.evaluate(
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
  const submit = async (text) => {
    const [request] = await Promise.all([
      b.waitForRequest((r) => r.url().endsWith('/command') && r.postDataJSON().action === 'ask'),
      send(b, text),
    ])
    return request.postDataJSON()
  }
  try {
    await nav(b, 'Notebooks')
    await click(b, 'Ask privately')
    const list = await submit('What changed?')
    await see(b, 'Recent document changes in Notebooks')
    await b.locator('jm-changes summary').first().click()
    await see(b, 'Original heading')
    await click(b, 'Follow up')
    const follow = await submit('Quote the text added in the first result verbatim. No commentary.')
    assert.ok(follow.reply)
    const answer = b.locator('[id^="job-"]').filter({ hasNot: b.locator('jm-changes') })
    await answer
      .getByText(/original heading/i)
      .first()
      .waitFor({ timeout: 90000 })
    const receipt = await post('command', follow)
    assert.equal(receipt.status, 200)
    const job = receipt.data.job
    assert.ok(job)
    await b.getByRole('button', { name: 'Follow up', exact: true }).last().click()
    await b.locator('tr-composer textarea').fill('Unsent private follow-up')
    const usage = () => db.prepare('SELECT COUNT(*) n FROM calls').get().n
    assert.equal(usage(), 1)
    await click(a, 'Remove')
    await see(b, 'Result no longer available', 20000)
    const hidden = async () => {
      const snapshot = (await post('state')).data
      const state = JSON.stringify(snapshot.sections[0])
      for (const token of [follow.reply, job, 'Original heading']) assert.ok(!state.includes(token))
      assert.equal(await b.locator('jm-changes').count(), 0)
      assert.equal(await b.getByRole('button', { name: 'Follow up', exact: true }).count(), 0)
      assert.doesNotMatch(await b.locator('body').innerText(), /Original heading|Recent document changes/)
      for (const data of [
        list,
        follow,
        { ...follow, key: crypto.randomUUID() },
        { ...follow, reader: undefined, readerEpoch: undefined, key: crypto.randomUUID() },
      ]) {
        const res = await post('command', data)
        assert.ok([403, 404, 409].includes(res.status), 'Stale read returned ' + res.status)
        assert.equal(res.data.job, undefined)
      }
      assert.equal(usage(), 1)
      assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n, 2)
    }
    await hidden()
    assert.equal(await b.locator('tr-composer textarea').inputValue(), '')
    await b.reload()
    await nav(b, 'Alex’s Space')
    await see(b, 'Result no longer available')
    await hidden()
    await a.getByLabel('Role', { exact: true }).selectOption('editor')
    await click(a, 'Create link')
    const link = await a.getByLabel('Invitation link').inputValue()
    await b.goto('about:blank')
    await b.goto(link)
    await click(b, 'Use existing passkey and request access')
    await click(a, 'Confirm Alex')
    await see(a, 'Make Viewer')
    await see(b, 'Notebooks')
    await nav(b, 'Alex’s Space')
    await see(b, 'Result no longer available')
    await hidden()
    console.log(
      'Live removal and reload cleared previews and private draft. References denied through readmission. One model call.',
    )
  } finally {
    db.close()
  }
}
