import assert from 'node:assert/strict'
import './app/home'
const { binding, connect, models, transport } = await import('../src/server/providers')
const { id, one, run, Problem } = await import('../src/server/store')
const person = id()
run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Hosted person')
assert.equal(binding(person).localAvailable, false)
assert.throws(() => transport(person), /Connect a model provider/)
await assert.rejects(models(person, person), /Connect a model provider/)
await assert.rejects(
  connect(person, person, { key: id(), endpoint: 'http://127.0.0.1:11434/v1', credential: 'unused' }, () => {}),
  /public HTTPS model endpoint/,
)
await assert.rejects(
  connect(person, person, { key: id(), endpoint: 'https://192.168.1.1/v1', credential: 'unused' }, () => {}),
  /public HTTPS model endpoint/,
)
const originalFetch = globalThis.fetch
try {
  globalThis.fetch = (async (target: string) =>
    Response.json(
      target.endsWith('/models')
        ? { data: [{ id: 'test-hosted-model' }] }
        : {
            choices: [{ message: { content: 'Hosted answer' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 11, completion_tokens: 3 },
          },
    )) as any
  await connect(
    person,
    person,
    { key: id(), endpoint: 'https://models.example.org/v1', credential: 'disposable-test-key' },
    () => {},
  )
  const { command } = await import('../src/server/api')
  const { execute } = await import('../src/server/inference')
  command(person, { key: id(), scope: person, action: 'allowance', limit: 50000 })
  command(person, { key: id(), scope: person, action: 'model', model: 'test-hosted-model' })
  const { job } = command(person, { key: id(), scope: person, action: 'ask', text: 'Explain the fixture' })
  await execute(job, 1)
  assert.equal(one('SELECT remote FROM calls WHERE job=?', job).remote, 1)
  assert.equal(one('SELECT actual FROM calls WHERE job=?', job).actual, 14)
  assert.equal(one('SELECT state FROM jobs WHERE id=?', job).state, 'ready')
  globalThis.fetch = (async () => {
    throw new Problem('Provider timed out', 503)
  }) as any
  const failed = command(person, { key: id(), scope: person, action: 'ask', text: 'Retry the fixture' }).job
  await execute(failed, 1)
  assert.equal(one('SELECT state FROM jobs WHERE id=?', failed).state, 'blocked')
  assert.equal(one('SELECT remote,slot,actual FROM calls WHERE job=?', failed).remote, 1)
  assert.equal(one('SELECT slot FROM calls WHERE job=?', failed).slot, null)
  assert.equal(one('SELECT actual FROM calls WHERE job=?', failed).actual, null)
} finally {
  globalThis.fetch = originalFetch
}
