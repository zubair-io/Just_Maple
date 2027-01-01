import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

const questions = [
  [
    ['What is three plus four?', /^(7|seven)[.!]?$/i],
    ['What colour is a ripe lemon?', /^yellow[.!]?$/i],
    ['What is the capital of France?', /^paris[.!]?$/i],
  ],
  [
    ['What is six times four?', /^(24|twenty-four)[.!]?$/i],
    ['What gas do humans need to breathe?', /^oxygen[.!]?$/i],
    ['What is the capital of Japan?', /^tokyo[.!]?$/i],
  ],
]
const text = Array.from(
  { length: 210 },
  (_, i) =>
    '## Notebook ' +
    i +
    '\n\nOnly editors may change notebook ' +
    i +
    '. Viewers can read the latest version. Private drafts remain private.\n\n',
).join('')
const wait = async (fn) => {
  const end = Date.now() + 90000
  while (Date.now() < end) {
    const result = fn()
    if (result) return result
    await delay(20)
  }
  throw Error('No progress in 90 seconds')
}
const stats = (values) => {
  const sorted = values.slice().sort((a, b) => a - b)
  const at = (p) => sorted[Math.ceil(sorted.length * p) - 1]
  return { n: values.length, median: at(0.5), p95: values.length >= 100 ? at(0.95) : undefined, worst: at(1) }
}

export async function trial(pages, model) {
  const count = Number(process.env.JM_LOAD)
  assert.ok(Number.isInteger(count) && count >= 1 && count <= 20)
  const dir = process.env.JM_DATA
  assert.ok(dir.startsWith(process.cwd() + '/.local/trial.'))
  const db = new DatabaseSync(dir + '/app.sqlite', { readOnly: true })
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const rows = (sql, ...args) => db.prepare(sql).all(...args)
  const job = (id) => get('SELECT * FROM jobs WHERE id=?', id)
  const space = get("SELECT * FROM spaces WHERE name='Notebooks'")
  const people = rows(
    "SELECT person id FROM members WHERE space=? ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END",
    space.id,
  ).map((p) => p.id)
  const epoch = () => get('SELECT epoch FROM spaces WHERE id=?', space.id).epoch
  const doc = get('SELECT * FROM documents WHERE space=?', space.id)
  const acks = [],
    reads = [],
    starts = [],
    answers = [],
    stops = [],
    gaps = []
  let measuring = false
  async function call(i, action, args = {}, scope = people[i]) {
    const start = Date.now()
    const result = await pages[i].evaluate(
      async (data) => {
        const t = performance.now()
        const r = await fetch('/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
        const value = await r.json()
        if (!r.ok) throw Error(value.error)
        return { ...value, ack: performance.now() - t }
      },
      { action, key: crypto.randomUUID(), scope, ...args },
    )
    if (measuring) acks.push(result.ack)
    return { ...result, start }
  }
  const ask = (i, text) => call(i, 'ask', { text })
  const complete = async (id) =>
    wait(() => {
      const j = job(id)
      if (['queued', 'running'].includes(j.state)) return false
      assert.equal(j.state, 'ready', j.detail)
      return j
    })
  const reviewDone = async (id) => {
    const overall = Date.now() + 600000
    let progress = -1
    let stalled = Date.now() + 45000
    while (Date.now() < overall) {
      const j = job(id)
      if (!['queued', 'running'].includes(j.state)) {
        assert.equal(j.state, 'ready', j.detail)
        return j
      }
      const checked = get('SELECT COUNT(*) n FROM review_parts WHERE job=?', id).n
      if (checked > progress) {
        progress = checked
        stalled = Date.now() + 45000
      }
      if (Date.now() >= stalled) throw Error('Review made no checkpoint for 45 seconds')
      await delay(100)
    }
    throw Error('Review did not finish in ten minutes')
  }
  try {
    assert.equal(people.length, 2)
    assert.equal(get('SELECT COUNT(*) n FROM members WHERE space=?', space.id).n, 2)
    if (process.env.JM_LOAD_ENDPOINT) {
      for (const [i, scope] of [[0, people[0]], [1, people[1]], [0, space.id]]) {
        const connected = await pages[i].evaluate(async (input) => {
          const response = await fetch('/provider', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          })
          if (!response.ok) throw Error((await response.json()).error)
          return response.json()
        }, { key: crypto.randomUUID(), scope, endpoint: process.env.JM_LOAD_ENDPOINT, credential: 'local-trial' })
        assert.ok(connected.models.includes(model))
        await call(i, 'allowance', { limit: 1000000, ...(scope === space.id ? { epoch: epoch() } : {}) }, scope)
      }
    }
    for (const i of [0, 1]) await call(i, 'model', { model })
    if (process.env.JM_LOAD_ENDPOINT) await call(0, 'model', { model, epoch: epoch() }, space.id)
    await call(0, 'allowance', { limit: 1000000, epoch: epoch() }, space.id)
    await call(0, 'save', { id: doc.id, base: doc.head, body: text, epoch: epoch() }, space.id)
    const warm = await ask(0, 'What is two plus two?')
    assert.match((await complete(warm.job)).detail, /\b(4|four)\b/i)
    console.log('Warmup excluded', Date.now() - warm.start)
    measuring = true
    let review,
      finished = 0
    async function verify() {
      const j = await reviewDone(review)
      const coverage = JSON.parse(j.usage).coverage
      const calls = rows('SELECT * FROM calls WHERE job=? ORDER BY rowid', review)
      assert.ok(coverage.length > 3)
      assert.equal(calls.length, coverage.length)
      let cursor = 0
      for (const [i, part] of coverage.entries()) {
        assert.equal(part.start, cursor)
        cursor = part.end
        if (i) gaps.push(calls[i].finished - calls[i - 1].finished)
      }
      assert.equal(cursor, Buffer.byteLength(text))
      for (const f of JSON.parse(j.findings))
        assert.equal(Buffer.from(text).subarray(f.start, f.end).toString(), f.quote)
      finished++
    }
    for (let n = 0; n < count; n++) {
      if (review && job(review).state === 'ready') {
        await verify()
        review = null
      }
      if (!review) review = (await ask(n % 2, 'Review Notebooks requirements and find missing tests')).job
      const active = await wait(() => get("SELECT * FROM calls WHERE job=? AND slot='busy'", review))
      const batches = await Promise.all(
        [0, 1].map(async (i) => {
          for (const q of [
            'How many documents in Notebooks?',
            'Count documents in Notebooks',
            'How many docs in Notebooks?',
          ]) {
            const read = await ask(i, q)
            assert.match(get('SELECT answer FROM messages WHERE id=?', read.message).answer, /1 document/)
            reads.push(Date.now() - read.start)
          }
          const mixed = await ask(i, 'How many documents in Notebooks? Review Notebooks requirements.')
          assert.match(get('SELECT answer FROM messages WHERE job=?', mixed.job).answer, /1 document/)
          reads.push(Date.now() - mixed.start)
          const sent = []
          for (const [q, pattern] of questions[i]) sent.push({ ...(await ask(i, q)), pattern, i })
          const stopped = await call(i, 'stop', { id: mixed.job, generation: 1 })
          assert.equal(job(mixed.job).state, 'cancelled')
          assert.equal(get('SELECT 1 FROM calls WHERE job=?', mixed.job), undefined)
          stops.push(stopped.ack)
          return sent
        }),
      )
      assert.equal(get("SELECT attempt FROM calls WHERE slot='busy'")?.attempt, active.attempt)
      const records = await Promise.all(
        batches.flat().map(async ({ job: id, start, pattern, i }) => {
          const j = await complete(id)
          assert.match(j.detail, pattern)
          const c = get('SELECT * FROM calls WHERE job=?', id)
          assert.equal(c.actor, people[i])
          assert.equal(c.payer, people[i])
          starts.push(c.started - start)
          answers.push(Date.now() - start)
          return { actor: i, queue: c.started - start, ready: j.updated - start, tokens: c.actual }
        }),
      )
      console.log('burst', n + 1, JSON.stringify(records))
    }
    await verify()
    const calls = rows('SELECT * FROM calls ORDER BY rowid')
    assert.equal(calls.filter((c) => c.kind === 'answer').length, 1 + count * 6)
    assert.equal(get("SELECT COUNT(*) n FROM jobs WHERE state='cancelled'").n, count * 2)
    assert.equal(get('SELECT COUNT(*) n FROM tariffs').n, 0)
    for (const [i, c] of calls.entries()) {
      assert.ok(c.actual > 0 && c.finished && !c.slot)
      assert.equal(c.model, model)
      if (i) assert.ok(c.started >= calls[i - 1].finished)
    }
    assert.equal(
      get("SELECT COUNT(*) n FROM calls c JOIN jobs j ON j.id=c.job WHERE j.state='cancelled'").n,
      0,
    )
    console.log(
      'metrics',
      JSON.stringify({
        model,
        finished,
        ack: stats(acks),
        read: stats(reads),
        queue: stats(starts),
        useful: stats(answers),
        checkpointGap: stats(gaps),
        stop: stats(stops),
        // The assertion above excludes every dispatch for a stopped job.
        cancelledProviderBytes: 0,
        cancelledTokens: 0,
        totalTokens: calls.reduce((sum, c) => sum + c.actual, 0),
        stoppedJobs: stops.length,
        price: null,
        warmupTokens: calls[0].actual,
        interactiveTokens: calls
          .slice(1)
          .filter((c) => c.kind === 'answer')
          .reduce((n, c) => n + c.actual, 0),
        reviewTokens: calls.filter((c) => c.kind === 'review').reduce((n, c) => n + c.actual, 0),
        coverage: 'All source bytes and quote ranges verified',
      }),
    )
    assert.equal(starts.length, 6 * count)
    assert.equal(reads.length, 8 * count)
    assert.equal(stops.length, 2 * count)
    assert.ok((stats(acks).p95 ?? stats(acks).worst) < 500)
    assert.ok(reads.filter((ms) => ms < 2000).length >= reads.length * 0.9)
    assert.ok((stats(starts).p95 ?? stats(starts).worst) <= 10000, 'Interactive queue exceeded ten seconds')
  } finally {
    db.close()
  }
}
