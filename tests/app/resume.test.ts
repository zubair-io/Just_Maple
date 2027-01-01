import { test, expect } from 'bun:test'
import './home'
const { run, one, id } = await import('../../src/server/store')
const { recover } = await import('../../src/server/scheduler')
test('restart only reissues an undispatched claim and fences the previous generation', () => {
  for (const mode of ['undispatched', 'measured', 'receipt', 'selected']) {
    const key = id()
    run(
      "INSERT INTO jobs(id,state,generation,attempt,receipt,selected) VALUES(?,'running',2,?,?,?)",
      key,
      id(),
      mode === 'receipt' ? '{}' : null,
      mode === 'selected' ? '[]' : null,
    )
    run(
      'INSERT INTO calls(attempt,job,generation,actual) VALUES(?,?,?,1)',
      id(),
      key,
      mode === 'measured' ? 2 : 1,
    )
    recover()
    recover()
    const job = one('SELECT * FROM jobs WHERE id=?', key)
    expect(job.state).toBe(mode === 'undispatched' ? 'queued' : 'blocked')
    if (mode === 'undispatched') {
      expect(job.generation).toBe(3)
      expect(job.attempt).toBeNull()
    }
    run('DELETE FROM jobs WHERE id=?', key)
    run('DELETE FROM calls WHERE job=?', key)
  }
})
