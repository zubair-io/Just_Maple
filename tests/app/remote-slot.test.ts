import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import './home'

const { command } = await import('../../src/server/api')
const { id, one, run } = await import('../../src/server/store')
const { balance, finish, pick, recover, reserve, slot } = await import('../../src/server/scheduler')

test('an interrupted hosted call releases capacity but retains its original payer and estimate', async () => {
  const actor = id()
  run('INSERT INTO people VALUES(?,?,1,?)', actor, 'Hosted recovery', 'model')
  const ask = (text: string) => command(actor, { key: id(), scope: actor, action: 'ask', text }).job
  const interrupted = ask('First request')
  const waiting = ask('Second request')
  const attempt = id()
  run("UPDATE jobs SET state='running',attempt=? WHERE id=?", attempt, interrupted)
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import {reserve} from './src/server/scheduler'
       import {one} from './src/server/store'
       reserve(one('SELECT * FROM jobs WHERE id=?','${interrupted}'),'${attempt}','sample',true)
       process.kill(process.pid,'SIGKILL')`,
    ],
    { env: { ...process.env, JM_DATA: process.env.JM_DATA } },
  )
  await child.exited
  expect(child.signalCode).toBe('SIGKILL')
  expect(slot().attempt).toBe(attempt)
  expect(one('SELECT remote FROM calls WHERE attempt=?', attempt).remote).toBe(1)
  recover()
  expect(slot()).toBeNull()
  expect(one('SELECT state FROM jobs WHERE id=?', interrupted).state).toBe('blocked')
  expect(one('SELECT state FROM jobs WHERE id=?', waiting).state).toBe('queued')
  expect(pick()).not.toBeNull()
  const original = one('SELECT payer,actual,finished,cleared FROM calls WHERE attempt=?', attempt)
  expect(original.payer).toBe(actor)
  expect(original.actual).toBeNull()
  expect(original.finished).toBeGreaterThan(0)
  expect(original.cleared).toBeGreaterThan(0)
  const held = balance(actor).reserved
  expect(held).toBeGreaterThan(4096)
  run('UPDATE calls SET finished=? WHERE attempt=?', Date.now() - 901000, attempt)
  expect(balance(actor).estimated).toBe(held)

  const timedOut = id()
  run("UPDATE jobs SET state='running',attempt=? WHERE id=?", timedOut, waiting)
  reserve(one('SELECT * FROM jobs WHERE id=?', waiting), timedOut, 'sample', true)
  finish(timedOut, false)
  expect(slot()).toBeNull()
  expect(one('SELECT actual,cleared FROM calls WHERE attempt=?', timedOut).actual).toBeNull()
  expect(one('SELECT cleared FROM calls WHERE attempt=?', timedOut).cleared).toBeGreaterThan(0)
  run("UPDATE jobs SET state='blocked' WHERE id=?", waiting)
})

test('an existing call without provider classification remains conservative on upgrade', async () => {
  const home = mkdtempSync(tmpdir() + '/jm-legacy-slot-')
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `import {db,one} from './src/server/store'
       db.exec(\`CREATE TABLE calls(
         attempt TEXT PRIMARY KEY,job TEXT,generation INTEGER,actor TEXT,payer TEXT,model TEXT,kind TEXT,
         started INTEGER,period TEXT,ceiling INTEGER,actual INTEGER,finished INTEGER,
         slot TEXT,cleared INTEGER,UNIQUE(job,generation));\`)
       db.exec("INSERT INTO calls(attempt,slot) VALUES('prior','busy')")
       const {recover}=await import('./src/server/scheduler')
       recover()
       const c=one("SELECT slot,remote FROM calls WHERE attempt='prior'")
       if(c.slot!=='unknown'||c.remote!==0)process.exit(1)`,
      ],
      { env: { ...process.env, JM_DATA: home } },
    )
    expect(await child.exited).toBe(0)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
