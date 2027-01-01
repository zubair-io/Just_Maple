import { test, expect } from 'bun:test'
import './home'
import { alertsFor } from '../../src/web/alerts'
const { run, id } = await import('../../src/server/store')
const { snapshot } = await import('../../src/server/api')

test('pending decisions and their chat targets survive the recent history cutoff', () => {
  const actor = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', actor, 'Test')
  const first = id()
  for (let n = 0; n <= 100; n++) {
    const job = n ? id() : first
    run(
      "INSERT INTO jobs(id,actor,scope,source,kind,generation,state,detail,created,updated,findings,usage) VALUES(?,?,?,?,'review',1,?,'test',?,?,'[]','{}')",
      job,
      actor,
      actor,
      actor,
      n ? 'ready' : 'blocked',
      n,
      n,
    )
    run('INSERT INTO messages(id,scope,actor,text,job) VALUES(?,?,?,?,?)', id(), actor, actor, 'Request', job)
  }
  const home = () => snapshot({ id: actor, active: 1 }).sections![0]
  const state = home()
  expect(alertsFor([state], actor, []).map((a) => a.id)).toEqual(['job-' + first])
  expect(state.messages.some((m) => m.job === first)).toBe(true)
  run("UPDATE jobs SET state='ready' WHERE id=?", first)
  expect(home().messages).toHaveLength(100)
  expect(home().jobs).toHaveLength(100)
})

test('only distinct decisions I can act on, soonest deadline then oldest blocker', () => {
  const s = {
    id: 's',
    role: 'owner',
    jobs: [
      { id: 'new', actor: 'me', created: 5, state: 'blocked' },
      { id: 'old', actor: 'me', created: 1, state: 'blocked' },
      { id: 'other', actor: 'them', state: 'waiting' },
      { id: 'active', actor: 'me', state: 'running' },
    ],
    invitations: [
      { id: 'past', claimant: 'a', expires: 10 },
      { id: 'now', claimant: 'b', expires: 30 },
    ],
    recovery: { id: 'lost', editor: 'them', canClaim: false, expires: 5 },
    conflicts: [],
  }
  expect(alertsFor([s, s], 'me', [], 20).map((a) => a.id)).toEqual(['invite-now', 'job-old', 'job-new'])
  expect(alertsFor([{ ...s, role: 'viewer' }], 'me', [], 20)).toEqual([])
})

test('the designated successor sees owner loss during the waiting window', () => {
  const space = {
    id: 'shared', role: 'editor', archived: 1, jobs: [], invitations: [], conflicts: [],
    recovery: { id: 'case', editor: 'alex', canClaim: false, expires: 500 },
  }
  expect(alertsFor([space], 'alex', [], 100)).toEqual([{
    id: 'recover-case', scope: 'shared', label: 'Owner access lost', page: 'people', expires: 500,
    created: undefined,
  }])
  expect(alertsFor([space], 'another', [], 100)).toEqual([])
  expect(alertsFor([{ ...space, role: 'viewer' }], 'alex', [], 100)).toEqual([])
  expect(alertsFor([{ ...space, role: 'viewer' }], 'another', [], 100)).toEqual([])
  expect(alertsFor([space], 'alex', [], 501)).toEqual([])
})
