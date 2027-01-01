import { test, expect, setSystemTime } from 'bun:test'
import './home'
const { id, run, one, all } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { execute } = await import('../../src/server/inference')
const { finish } = await import('../../src/server/scheduler')
const owner = id(),
  editor = id()
for (const actor of [owner, editor]) run('INSERT INTO people VALUES(?,?,1,?)', actor, actor, 'personal')
function act(actor: string, scope: string, action: string, args: any = {}): any {
  return command(actor, { scope, action, key: id(), ...args })
}
function space() {
  const scope = act(owner, owner, 'create', { name: id() }).id
  act(owner, scope, 'model', { model: 'script' })
  run("INSERT INTO members VALUES(?,?,'editor')", scope, editor)
  return scope
}
const plan = { model: 'script', version: 0, inputRate: 0, outputRate: 0, fixed: 700000, cap: 1000000 }
const ask = (scope: string) => act(editor, scope, 'ask', { text: 'What time is the meeting?' }).job
const status = (job: string) => one('SELECT * FROM jobs WHERE id=?', job)
async function scripted(fn: (seen: string[]) => Promise<void>) {
  const original = globalThis.fetch,
    seen: string[] = []
  setSystemTime(new Date('2027-03-01T23:55:00Z'))
  globalThis.fetch = (async (_: any, init: any) => {
    seen.push(JSON.parse(init.body).model)
    return Response.json({ choices: [{ message: { content: 'No time recorded.' } }] })
  }) as any
  try {
    await fn(seen)
  } finally {
    globalThis.fetch = original
    setSystemTime()
  }
}
test('J18 and F10: two requests compete for the last dollar, other Spaces continue', async () => {
  await scripted(async (seen) => {
    const a = space(),
      b = space()
    expect(() => act(editor, a, 'tariff', plan)).toThrow()
    act(owner, a, 'tariff', plan)
    expect(() => act(owner, a, 'tariff', plan)).toThrow()
    const first = ask(a),
      second = ask(a)
    await Promise.all([execute(first, 1), execute(second, 1).catch((e) => expect(e.message).toBe('Busy'))])
    if (status(second).state === 'queued') await execute(second, 1)
    expect(status(first).state).toBe('ready')
    expect(status(second).detail).toContain('USD')
    expect(status(second).state).toBe('blocked')
    expect(one('SELECT count(*) n FROM calls WHERE payer=?', a).n).toBe(1)
    await execute(ask(b), 1)
    expect(seen).toEqual(['script', 'script'])
    expect(
      snapshot(one('SELECT * FROM people WHERE id=?', editor)).sections!.find((s) => s.id === a).budget,
    ).toBeNull()
  })
})
test('F09: missing receipt crosses midnight, settles once at original rates and never redispatches', async () => {
  const { spending, estimate, dueEstimate } = await import('../../src/server/spending')
  await scripted(async (seen) => {
    const a = space()
    act(owner, a, 'tariff', { ...plan, fixed: 0, inputRate: 2, outputRate: 7 })
    const job = ask(a)
    globalThis.fetch = (async () => {
      seen.push('script')
      throw Error('Connection dropped after dispatch')
    }) as any
    await execute(job, 1)
    expect(status(job).state).toBe('blocked')
    const { attempt, maximum } = one('SELECT * FROM charges WHERE scope=?', a)
    const original = () => spending(a, '2027-03-01')
    expect(original().reserved).toBe(maximum)
    expect(maximum).toBeGreaterThan(4096 * 7)
    act(owner, a, 'tariff', { ...plan, version: 1 })
    setSystemTime(new Date('2027-03-02T00:09:59Z'))
    estimate(attempt)
    expect(original().estimated).toBe(0)
    setSystemTime(new Date('2027-03-02T00:10:00Z'))
    const due = []
    for (let i = 0; i < 10 && dueEstimate(); i++) {
      due.push(dueEstimate())
      estimate(due.at(-1))
    }
    expect(due).toContain(attempt)
    estimate(attempt)
    estimate(attempt)
    expect(original().estimated).toBe(maximum)
    expect(original().reserved).toBe(0)
    expect(spending(a, '2027-03-02').estimated).toBe(0)
    for (let i = 0; i < 2; i++) finish(attempt, true, { prompt_tokens: 10, completion_tokens: 4 })
    expect(original().settled).toBe(48)
    expect(original().estimated).toBe(0)
    expect(all('SELECT kind,delta FROM settlements WHERE attempt=? ORDER BY version', attempt)).toEqual([
      { kind: 'estimate', delta: maximum },
      { kind: 'receipt', delta: 48 - maximum },
    ])
    await execute(job, 1)
    expect(seen).toEqual(['script'])
  })
})
test('owners can release one charge with evidence and stale commands cannot overwrite it', async () => {
  await scripted(async () => {
    const a = space()
    act(owner, a, 'tariff', plan)
    const job = ask(a)
    await execute(job, 1)
    const attempt = status(job).attempt
    const args = { attempt, revision: 0, amount: 0, reason: 'No charge', proof: 'Statement row 4' }
    expect(() => act(editor, a, 'adjust', args)).toThrow()
    expect(() => act(owner, a, 'adjust', { ...args, proof: '' })).toThrow()
    act(owner, a, 'adjust', args)
    expect(() => act(owner, a, 'adjust', args)).toThrow()
    expect(one('SELECT kind,amount FROM spending WHERE attempt=?', attempt)).toEqual({
      kind: 'owner',
      amount: 0,
    })
  })
})

test('a lower limit tomorrow does not retroactively turn yesterday into an overage', async () => {
  await scripted(async (seen) => {
    const a = space()
    act(owner, a, 'tariff', plan)
    const first = ask(a)
    await execute(first, 1)
    finish(status(first).attempt, true, { prompt_tokens: 1, completion_tokens: 1 })
    setSystemTime(new Date('2027-03-02T00:01:00Z'))
    act(owner, a, 'tariff', { ...plan, version: 1, cap: 400000, fixed: 300000 })
    const next = ask(a)
    await execute(next, 1)
    expect(status(next).state).toBe('ready')
    expect(seen.length).toBe(2)
  })
})
test('a real overage from a late receipt holds dispatch across UTC days until covered', async () => {
  await scripted(async (seen) => {
    const a = space()
    act(owner, a, 'tariff', { ...plan, inputRate: 1 })
    const first = ask(a)
    await execute(first, 1)
    setSystemTime(new Date('2027-03-02T00:01:00Z'))
    finish(status(first).attempt, true, { prompt_tokens: 400000, completion_tokens: 1 })
    const next = ask(a)
    await execute(next, 1)
    expect(status(next).state).toBe('blocked')
    act(owner, a, 'tariff', { ...plan, version: 1, cap: 1200000 })
    await execute(ask(a), 1)
    expect(seen.length).toBe(2)
  })
})

// Bypass the single-endpoint queue to prove the money limit itself serializes
// independent SQLite writers, even when there is no competing inference slot.
test('F10: independent processes cannot both reserve the same USD allowance', async () => {
  const scope = space()
  act(owner, scope, 'tariff', plan)
  const children = [id(), id()].map((attempt) =>
    Bun.spawn(
      [
        process.execPath,
        '-e',
        `
 import {db} from './src/server/store'
 import {hold} from './src/server/spending'
 try{
 db.transaction(()=>{hold('${scope}','script','${attempt}','2027-03-01',1,1); Bun.sleepSync(80)}).immediate()
 }catch(e){if(!e.message.includes('USD allowance'))throw e;process.exit(2)}
 `,
      ],
      { env: { ...process.env, JM_DATA: process.env.JM_DATA } },
    ),
  )
  expect((await Promise.all(children.map((c) => c.exited))).sort()).toEqual([0, 2])
  expect(one('SELECT sum(maximum) n FROM charges WHERE scope=?', scope).n).toBe(700000)
})
