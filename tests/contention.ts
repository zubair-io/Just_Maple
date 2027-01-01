// Run against a disposable home only. Exercise the same command boundary as
// the browser, with actual Temporal activities and the local Ollama endpoint.
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
process.env.JM_DATA = mkdtempSync(resolve('.local/contention-'))
process.env.JM_TEMPORAL ||= '127.0.0.1:17233'
process.env.PORT = '4397'
process.env.JM_ORIGIN = 'http://localhost:4397'
process.env.JM_SETUP = crypto.randomUUID()
const { id, run, one, all } = await import('../src/server/store')
const { command } = await import('../src/server/api')
const model = process.env.JM_MODEL || 'muse-glimmer-1.5:30b-nvfp4'
const a = id(),
  b = id()
for (const actor of [a, b]) run('INSERT INTO people VALUES(?,?,1,?)', actor, actor, model)
function call(actor: string, scope: string, action: string, data: any = {}): any {
  return command(actor, { key: id(), scope, action, ...data })
}
const space = call(a, a, 'create', { name: 'Workshop' }).id
run("INSERT INTO members VALUES(?,?,'editor')", space, b)
call(a, space, 'model', { model })
call(a, space, 'save', {
  base: 0,
  title: 'Notes',
  body: 'Editors can change a note. Owners can revoke access. Viewers can read the current revision. Reconnecting users catch up after a network failure. Private drafts never enter shared history.',
})
const until = async (check: () => boolean, timeout = 120000) => {
  const start = Date.now()
  while (!check()) {
    assert.ok(Date.now() - start < timeout, 'Timed out waiting for progress')
    await Bun.sleep(30)
  }
}
const server = Bun.spawn(['bun', 'src/server/main.ts'], {
  env: { ...process.env },
  stdout: 'ignore',
  stderr: 'inherit',
})
let worker
try {
  await until(() => existsSync(process.env.JM_DATA + '/worker.json'), 4000)
  await Bun.sleep(300)
  assert.equal(server.exitCode, null)
  worker = Bun.spawn(['node', 'src/worker/main.mjs'], {
    env: { ...process.env },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  const ask = (actor: string, text: string) => call(actor, actor, 'ask', { text })
  const review = ask(a, 'Review Workshop requirements and find missing tests').job
  await until(() => !!one("SELECT 1 FROM calls WHERE job=? AND slot='busy'", review), 20000)
  const start = performance.now()
  for (const actor of [a, b]) {
    const { message } = ask(actor, 'How many documents in Workshop?')
    assert.match(one('SELECT answer FROM messages WHERE id=?', message).answer, /1 document/)
  }
  const mixed = ask(b, 'How many documents in Workshop? Review Workshop requirements.')
  assert.match(one('SELECT answer FROM messages WHERE job=?', mixed.job).answer, /1 document/)
  const reads = performance.now() - start
  const questions = [
    ask(a, 'What is three plus four?').job,
    ask(b, 'What colour is a lemon?').job,
    ask(a, 'What is the capital of France?').job,
  ]
  call(b, b, 'stop', { id: mixed.job })
  assert.equal(one('SELECT state FROM jobs WHERE id=?', mixed.job).state, 'cancelled')
  assert.equal(one('SELECT 1 FROM calls WHERE job=?', mixed.job), null)
  await until(() => !one("SELECT 1 FROM jobs WHERE state IN ('queued','running')"))
  const rows = all(
    `SELECT j.kind,j.state,c.started-j.created waitMs,c.finished-j.created resultMs,c.actual tokens FROM jobs j JOIN calls c ON c.job=j.id ORDER BY c.rowid`,
  )
  console.log({ readsMs: reads, rows })
  assert.equal(rows.length, questions.length + 1)
  const expected = [/\b(7|seven)\b/i, /\byellow\b/i, /\bparis\b/i]
  questions.forEach((job, i) =>
    assert.match(one('SELECT detail FROM jobs WHERE id=?', job).detail, expected[i]),
  )
  for (const row of rows) assert.equal(row.state, 'ready')
  assert.equal(one('SELECT count(*) n FROM calls WHERE slot IS NOT NULL').n, 0)
  assert.equal(one('SELECT 1 FROM calls a JOIN calls b ON b.rowid>a.rowid WHERE b.started<a.finished'), null)
  assert.ok(reads < 2000)
  assert.ok(
    rows.slice(1).every((row) => row.waitMs <= 10000),
    'Interactive start exceeded 10 seconds',
  )
} finally {
  worker?.kill()
  server.kill()
  await Promise.all([server.exited, worker?.exited])
}
