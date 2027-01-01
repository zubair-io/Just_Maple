import { existsSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

export async function pause(page, phase) {
  const path = process.env.JM_RECOVERY_TRIAL + '/' + phase
  writeFileSync(path, '')
  for (let i = 0; i < 600 && !existsSync(path + '.ready'); i++) await page.waitForTimeout(150)
  assert.ok(existsSync(path + '.ready'), phase + ' did not finish')
}

async function post(page, path, args) {
  return page.evaluate(
    async ({ path, args }) => {
      const result = await fetch('/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      return { code: result.status, data: await result.json() }
    },
    { path, args },
  )
}
export async function recovered({ a, b, click, see, state }) {
  const notebooks = (await state(a)).sections.find((s) => s.name === 'Notebooks')
  const doc = notebooks.docs.find((d) => d.title === 'Acceptance checklist').id
  for (const [phase, version] of [
    ['workflow-ahead', 3],
    ['app-ahead', 4],
  ]) {
    await pause(a, phase)
    for (const [page, name] of [
      [a, 'Zubair'],
      [b, 'Alex'],
    ]) {
      assert.equal((await state(page)).person, undefined, 'stale session must fail')
      await page.reload()
      await click(page, 'Sign in with a passkey')
      await see(page, name + '’s Space')
    }
    const personal = (await state(a)).person.id
    assert.equal((await state(b)).sections.length, 1)
    assert.equal((await post(b, 'doc', { id: doc })).code, 404)
    assert.equal((await post(b, 'search', { scope: notebooks.id, q: 'Alex' })).code, 404)
    for (const q of ['Starlight', 'Daylight']) {
      const hits = await post(a, 'search', { scope: personal, q })
      assert.equal(hits.code, 200)
      assert.deepEqual(hits.data, [])
    }
    const own = await state(a)
    assert.doesNotMatch(JSON.stringify(own), /Starlight|Daylight/)
    const restored = await post(a, 'doc', { id: doc })
    assert.equal(restored.code, 200)
    assert.equal(restored.data.head, version)
    assert.equal(own.sections[0].jobs.filter((j) => j.state === 'verified').length, 1)
    assert.ok(
      own.sections.every((s) =>
        s.jobs.every((j) => !['queued', 'running', 'waiting', 'conflict'].includes(j.state)),
      ),
    )
    console.log(
      phase,
      'old sessions rejected, two fresh passkeys accepted, revoked document and search denied, both note versions absent, verified receipt retained, head',
      version,
    )
  }
}
