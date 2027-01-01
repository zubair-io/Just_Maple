import { test, expect } from 'bun:test'
import './home'
const { run, one, id } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')

test('a matched quote can support a wrong conclusion. Feedback is separate from acceptance', () => {
  const owner = id(),
    editor = id(),
    scope = id(),
    job = id()
  for (const person of [owner, editor]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  run("INSERT INTO spaces VALUES(?, 'Test','book',1,NULL,0)", scope)
  run("INSERT INTO members VALUES(?,?,'owner'),(?,?,'editor')", scope, owner, scope, editor)
  run(
    `INSERT INTO jobs(id,scope,actor,source,kind,generation,state,detail,findings,usage)
    VALUES(?,?,?,?,'review',2,'ready','1 source quotes matched · conclusions unreviewed',?,?)`,
    job,
    scope,
    owner,
    scope,
    JSON.stringify([{ quote: 'Only Editors may write', item: 'Viewers may write' }]),
    '{}',
  )
  const read = () => snapshot({ id: owner, active: 1 }).sections.find((s) => s.id === scope)!.jobs[0]
  expect(read().quality.history).toEqual([])
  const critique = {
    key: id(),
    scope,
    action: 'judge',
    epoch: 1,
    id: job,
    version: read().quality.version,
    prior: null,
    verdict: 'changes',
    reason: 'The quote excludes viewers.',
  }
  expect(() => command(editor, { ...critique, epoch: 0 })).toThrow()
  command(editor, critique)
  command(editor, critique)
  expect(read().quality.history).toHaveLength(1)
  expect(read().quality.history[0]).toMatchObject({ actor: editor, verdict: 'changes' })
  expect(read().detail).not.toContain('unreviewed')
  const accept = { ...critique, key: id(), reason: '', verdict: 'accept' }
  expect(() => command(owner, accept)).toThrow()
  accept.prior = read().quality.prior
  expect(() => command(editor, accept)).toThrow()
  command(owner, accept)
  expect(read().quality.history.map((r: any) => r.verdict)).toEqual(['changes', 'accept'])
  expect(read().state).toBe('ready')
  run("UPDATE members SET role='viewer' WHERE person=?", editor)
  const update = { ...critique, key: id(), prior: read().quality.prior }
  expect(() => command(editor, update)).toThrow()
  run('DELETE FROM members WHERE person=?', editor)
  expect(() => command(editor, update)).toThrow()
  run('UPDATE jobs SET generation=3 WHERE id=?', job)
  expect(read().quality.history).toEqual([])
  expect(() => command(owner, { ...update, prior: null })).toThrow()
  run('INSERT INTO suppressed VALUES(?)', job)
  expect(read()).toBeUndefined()
  expect(() => command(owner, update)).toThrow()
})
