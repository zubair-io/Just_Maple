import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'

export async function trial({ a, b, nav, option, see, send, shot }) {
  const db = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  try {
    if (process.env.JM_POPULATED === '1') {
      for (let i = 0; i < 80 && db.prepare('SELECT count(*) n FROM spaces').get().n !== 20; i++)
        await a.waitForTimeout(100)
      for (const [table, total] of [
        ['spaces', 20],
        ['messages', 10000],
        ['revisions', 1000],
      ])
        assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, total)
      await a.reload()
      await b.reload()
      await see(a, 'Zubair’s Space')
      await see(b, 'Alex’s Space')
      await nav(a, 'Notebooks')
      await see(a, 'Shared with')
      await a.waitForTimeout(1100)
      const address = new URL('/events', a.url()).href
      const denied = await fetch(address)
      assert.equal(denied.status, 401)
      const foreign = await a.request.get(address, { headers: { Origin: 'https://example.org' } })
      assert.equal(foreign.status(), 403)
      const sizes = []
      const measure = async (r) => {
        if (r.url().endsWith('/state')) sizes.push((await r.body()).length)
      }
      a.on('response', measure)
      b.on('response', measure)
      await a.waitForTimeout(4200)
      a.off('response', measure)
      b.off('response', measure)
      console.log(
        'Idle 4 seconds, two clients',
        sizes.length,
        'snapshots',
        sizes.reduce((s, n) => s + n, 0),
        'bytes',
      )
      assert.equal(sizes.length, 0, 'No repeated idle snapshots expected')
    }
    const result = 'Notebooks · Acceptance checklist · revision 1 · 2 words'
    const question = 'How many words are in Acceptance checklist in Notebooks?'
    await send(b, question)
    await see(b, result)
    await shot(b, 'words-private')
    if (!process.env.JM_POPULATED) await option(a, 'Conversation')
    await see(a, 'Nothing said here yet')
    const owner = await a.evaluate(
      async () =>
        await (
          await fetch('/state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
        ).json(),
    )
    assert.ok(!JSON.stringify(owner).includes(question))
    assert.ok(!JSON.stringify(owner).includes(result))
    await nav(b, 'Notebooks')
    await see(b, 'Shared with')
    await send(b, 'Count the words in Acceptance checklist')
    await see(a, result)
    await see(b, result)
    await shot(a, 'words-shared')
    const times = []
    if (process.env.JM_READ_TIMING === '1') {
      const input = b.locator('tr-composer textarea')
      const button = b.getByRole('button', { name: 'Send', exact: true })
      for (let i = 0; i < 100; i++) {
        await input.fill(
          i === 99 ? 'Count words in Acceptance checklist' : 'Word count for Acceptance checklist',
        )
        const ack = b
          .waitForResponse((r) => r.url().endsWith('/command') && r.request().postDataJSON().action === 'ask')
          .then(async (r) => {
            assert.ok(r.ok())
            await r.finished()
            return performance.now()
          })
        let start = 0
        await button.evaluate((el) => {
          el.addEventListener(
            'click',
            () => {
              window.started = performance.now()
            },
            { once: true, capture: true },
          )
        })
        await button.click()
        const sent = await b.evaluate(() => performance.timeOrigin + window.started)
        start = sent - performance.timeOrigin
        const visible = async (p) =>
          p
            .waitForFunction(
              ([n, last]) =>
                Array.from(document.querySelectorAll('.thread .result')).filter((e) =>
                  e.textContent.includes('2 words'),
                ).length === n &&
                document.querySelectorAll('.thread .says').length === n &&
                (!last ||
                  Array.from(document.querySelectorAll('.thread .says')).at(-1).textContent ===
                    'Count words in Acceptance checklist'),
              [nFor(i), i === 99],
            )
            .then(() => performance.now() - start)
        const nFor = (i) => Math.min(i + 2, 100)
        const [local, other] = await Promise.all([visible(b), visible(a)])
        times.push({ ack: (await ack) - start, local, other })
      }
      for (const metric of ['ack', 'local', 'other']) {
        const sorted = times.map((t) => Math.round(t[metric])).sort((x, y) => x - y)
        console.log(metric, '100 samples ms median', sorted[49], 'p95', sorted[94], 'worst', sorted[99])
        if (process.env.JM_POPULATED === '1') assert.ok(sorted[94] < (metric === 'other' ? 1000 : 500))
      }
    }
    assert.equal(db.prepare('SELECT count(*) n FROM calls').get().n, 0)
    assert.equal(
      db.prepare("SELECT count(*) n FROM read_receipts WHERE capability='document.words'").get().n,
      2 + times.length,
    )
    console.log('Private reply isolated. Same shared revision verified by both browsers. No model calls.')
  } finally {
    db.close()
  }
}
