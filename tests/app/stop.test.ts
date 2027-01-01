import { test, expect } from 'bun:test'
import './home'
const { run, one, id } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { execute } = await import('../../src/server/inference')
const { slot } = await import('../../src/server/scheduler')
const actor = id(),
  other = id()
for (const person of [actor, other]) run("INSERT INTO people VALUES(?,?,1,'local')", person, person)
const ask = () => command(actor, { scope: actor, key: id(), action: 'ask', text: 'What is a maple?' }).job
const job = (key: string) => one('SELECT * FROM jobs WHERE id=?', key)
const stop = (key: string, generation = 1) => ({
  action: 'stop',
  scope: actor,
  id: key,
  generation,
  key: id(),
})
test('stop rejects another requester, wrong conversation and stale generation', () => {
  const key = ask()
  const space = command(actor, { action: 'create', scope: actor, key: id(), name: 'Notes' }).id
  expect(() => command(other, { ...stop(key), scope: other })).toThrow()
  expect(() => command(actor, { ...stop(key), scope: space })).toThrow()
  run('UPDATE jobs SET generation=2 WHERE id=?', key)
  expect(() => command(actor, stop(key))).toThrow()
  expect(job(key).state).toBe('queued')
  const msg = stop(key, 2)
  command(actor, msg)
  command(actor, msg)
  expect(job(key).generation).toBe(3)
})
test('stop discards a late answer and receives its usage without wedging the slot', async () => {
  const key = ask(),
    keep = ask(),
    old = globalThis.fetch
  let finish: any
  try {
    globalThis.fetch = ((_: unknown, init: any) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Error('disconnected')))
        finish = resolve
      })) as any
    const pending = execute(key, 1)
    try {
      command(actor, stop(key))
      expect(slot().slot).toBe('busy')
      expect(job(keep).state).toBe('queued')
      const jobs = snapshot({ id: actor, active: 1 }).sections[0].jobs
      expect(jobs.find((j: any) => j.id === key).queue).toContain('Stop requested')
    } finally {
      finish(
        Response.json({
          usage: { prompt_tokens: 10, completion_tokens: 22 },
          choices: [{ message: { content: 'LATE RESULT' } }],
        }),
      )
      await pending
    }
    expect(slot()).toBeNull()
    expect(job(key).state).toBe('cancelled')
    expect(JSON.stringify(job(key))).not.toContain('LATE RESULT')
    expect(one('SELECT actual FROM calls WHERE job=?', key).actual).toBe(32)
  } finally {
    globalThis.fetch = old
    command(actor, stop(keep))
  }
})
test('stop reports a previous disclosure and cannot undo a verified save', () => {
  const key = ask()
  run(`UPDATE jobs SET state='conflict',selected='[{}]' WHERE id=?`, key)
  command(actor, stop(key))
  expect(job(key).detail).toContain('already shared')
  const saved = ask()
  run("UPDATE jobs SET state='verified',receipt='{}' WHERE id=?", saved)
  expect(() => command(actor, stop(saved))).toThrow()
  expect(job(saved).state).toBe('verified')
})
