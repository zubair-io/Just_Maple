import { test, expect } from 'bun:test'
import './home'
const { run, one, hash, id } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
test('status follows a verified save only while both grants and the receipt still match', () => {
  const actor = id(),
    resolver = id(),
    job = id(),
    source = id(),
    target = id(),
    doc = id()
  for (const [person, name] of [
    [actor, 'Requester'],
    [resolver, 'Resolver'],
  ])
    run('INSERT INTO people VALUES(?,?,1,NULL)', person, name)
  for (const scope of [source, target]) {
    run("INSERT INTO spaces VALUES(?,?,'book',1,NULL,0)", scope, scope)
    run("INSERT INTO members VALUES(?,?,'owner')", scope, actor)
  }
  run("INSERT INTO members VALUES(?,?,'editor')", target, resolver)
  run("INSERT INTO documents VALUES(?,?,'Checklist',2)", doc, target)
  run("INSERT INTO revisions VALUES(?,1,'saved',?,?)", doc, resolver, job)
  const receipt = JSON.stringify({
    verifier: 'checklist-v1',
    doc,
    version: 1,
    actor: resolver,
    requester: actor,
    count: 1,
    digest: hash('saved'),
  })
  run('INSERT INTO checklist_checks VALUES(?,1,?)', job, receipt)
  run(
    `INSERT INTO jobs(id,actor,scope,source,target,kind,state,generation,receipt,doc,usage,detail,findings)
    VALUES(?,?,?,?,?,'review','verified',1,?,?,'{}','saved','[]')`,
    job,
    actor,
    actor,
    source,
    target,
    receipt,
    doc,
  )
  const query = { action: 'ask', key: id(), scope: actor, text: 'Where are we?' }
  const { message } = command(actor, query)
  expect(command(actor, query)).toEqual({ message })
  const current = () =>
    snapshot({ id: actor, active: 1 }).sections[0].messages.find((m) => m.id === message).status
  expect(current()[0].link).toEqual({ scope: target, doc, version: 1 })
  expect(current()[0].detail).toContain('Resolver saved 1 approved item')
  expect(one('SELECT answer FROM messages WHERE id=?', message).answer).toBeNull()
  expect(JSON.stringify(snapshot({ id: resolver, active: 1 }))).not.toContain(source)
  run("UPDATE revisions SET body='changed' WHERE doc=?", doc)
  expect(current()[0].link).toBeUndefined()
  expect(current()[0].detail).toContain('could not verify')
  run('DELETE FROM members WHERE person=? AND space=?', actor, target)
  expect(current()).toEqual([])
  run("INSERT INTO members VALUES(?,?,'owner')", target, actor)
  run('INSERT INTO suppressed VALUES(?)', job)
  expect(current()).toEqual([])
})
