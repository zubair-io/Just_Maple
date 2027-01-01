import assert from 'node:assert/strict'
import { Client, Connection } from '@temporalio/client'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

export async function trial({ a, b, nav, option, send }) {
  const { JM_DATA: dir, JM_CRASH: phase, JM_TEMPORAL: address } = process.env
  const db = new DatabaseSync(dir + '/app.sqlite', { readOnly: true })
  const { queue } = JSON.parse(readFileSync(dir + '/worker.json', 'utf8'))
  const connection = await Connection.connect({ address })
  const client = new Client({ connection })
  const text = 'What is the capital of Japan? Reply with just the city name.'
  try {
    await option(a, 'Conversation')
    await nav(b, 'Notebooks')
    await send(b, text)
    const read = () =>
      db.prepare('SELECT j.* FROM jobs j JOIN messages m ON m.job=j.id WHERE m.text=?').all(text)
    const deadline = Date.now() + 95000
    while (Date.now() < deadline) {
      if (existsSync(dir + '/restarted') && read()[0]?.state === 'ready') break
      await b.waitForTimeout(200)
    }
    assert.equal(
      readFileSync(dir + (phase.startsWith('api-') ? '/restart' : '/replace-worker'), 'utf8'),
      phase,
    )
    assert.ok(existsSync(dir + '/restarted'))
    const [job] = read()
    assert.equal(job.state, 'ready', job.detail)
    assert.match(job.detail, /^Tokyo[.!]?$/i)
    const id = queue + '-' + job.id + '-' + job.generation
    const handle = client.workflow.getHandle(id)
    await Promise.race([
      handle.result(),
      new Promise((_, reject) => setTimeout(() => reject(Error('Workflow failed to close')), 70000).unref()),
    ])
    const runs = []
    for await (const info of client.workflow.list({ query: "TaskQueue = '" + queue + "'" }))
      if (info.workflowId.startsWith(queue + '-' + job.id + '-')) runs.push(info.workflowId)
    assert.deepEqual(runs, [id])
    assert.equal(read().length, 1)
    const calls = db.prepare('SELECT * FROM calls WHERE job=?').all(job.id)
    assert.equal(calls.length, 1)
    assert.ok(calls[0].actual > 0)
    for (const page of [a, b]) {
      await page.reload()
      await nav(page, 'Notebooks')
      const answer = page.getByText(/^Tokyo[.!]?$/i)
      await answer.first().waitFor({ timeout: 10000 })
      assert.equal(await answer.count(), 1)
    }
    console.log(phase, 'one completed workflow, one metered call, one answer on both screens after reload')
  } finally {
    db.close()
    await connection.close()
  }
}

// Bun commits document saves synchronously. Interrupt its process on either
// side of a real Editor save and deliver the same command again after restart.
export async function saveTrial({ a, b, nav, option, field, click, see }) {
  const { JM_DATA: dir, JM_CRASH: phase } = process.env
  const body = 'Confirmed after reconnect'
  await nav(b, 'Notebooks')
  await option(b, 'Documents')
  await b.getByText('Acceptance checklist').first().click()
  await field(b, 'Document text', body)
  let resolve, reject
  const finished = new Promise((yes, no) => {
    resolve = yes
    reject = no
    setTimeout(() => no(Error('Save was not delivered')), 30000).unref()
  })
  await b.route('**/command', async (route) => {
    const command = route.request().postDataJSON()
    if (command.action !== 'save') return route.continue()
    try {
      const deliver = async () => {
        const response = await route.fetch()
        assert.equal(response.status(), 200)
        assert.deepEqual(await response.json(), { id: command.id, version: 2 })
        return response
      }
      if (phase === 'save-after') await deliver()
      writeFileSync(dir + '/restart', phase, { flag: 'wx' })
      for (let n = 0; n < 100 && !existsSync(dir + '/restarted'); n++) await b.waitForTimeout(120)
      assert.ok(existsSync(dir + '/restarted'))
      await deliver()
      await route.fulfill({ response: await deliver() })
      resolve(command)
    } catch (error) {
      reject(error)
      await route.abort()
    }
  })
  const [command] = await Promise.all([finished, click(b, 'Save document')])
  await see(b, 'Revision 2')
  await a.reload()
  await nav(a, 'Notebooks')
  await option(a, 'Documents')
  await a.getByText('Acceptance checklist').first().click()
  await see(a, 'Revision 2')
  assert.equal(await a.getByLabel('Document text').inputValue(), body)
  const db = new DatabaseSync(dir + '/app.sqlite', { readOnly: true })
  try {
    const rows = db.prepare('SELECT version,body FROM revisions WHERE doc=? ORDER BY version').all(command.id)
    assert.deepEqual(
      rows.map((r) => r.version),
      [1, 2],
    )
    assert.equal(rows[1].body, body)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM commands WHERE id=?').get(command.key).n, 1)
    console.log(phase, 'one receipt and one new revision after duplicate delivery, confirmed by both users')
  } finally {
    db.close()
  }
}
