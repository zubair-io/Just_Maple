import { test, expect } from 'bun:test'
import './home'
const { run, id, one, access } = await import('../../src/server/store')
const { command, invalidate } = await import('../../src/server/api')
const { declareLoss, recoveryFor, applyRecovery, checkRecovery } = await import('../../src/server/succession')
function fixture() {
  const owner = id(),
    editor = id(),
    viewer = id()
  for (const p of [owner, editor, viewer]) run('INSERT INTO people VALUES(?,?,1,NULL)', p, p)
  const scope = command(owner, { action: 'create', key: id(), scope: owner, name: 'Shared' }).id
  run("INSERT INTO members VALUES(?,?,'editor'),(?,?,'viewer')", scope, editor, scope, viewer)
  const call = (actor: string, action: string, args = {}) =>
    command(actor, { scope, key: id(), action, epoch: access(actor, scope).epoch, ...args })
  const nominate = { actor: owner, space: scope, recipient: editor, epoch: 1, recovery: 'nominate' }
  const key = () => run('INSERT INTO credentials VALUES(?,?,?,0)', id(), owner, new Uint8Array([1]))
  key()
  expect(() => checkRecovery(nominate)).toThrow()
  key()
  const open = () => {
    const p = recoveryFor(scope, editor)
    if (p?.proposal)
      applyRecovery({ ...nominate, actor: editor, recovery: 'consent:' + p.proposal }, invalidate)
    return declareLoss(scope, 'All authenticators lost', invalidate)
  }
  return { owner, editor, viewer, scope, call, nominate, open }
}
test('only a preselected current Editor can recover, after notice and confirmation', () => {
  const { owner, editor, viewer, scope, nominate, open, call } = fixture()
  expect(() => checkRecovery({ ...nominate, recipient: viewer })).toThrow()
  applyRecovery(nominate, invalidate)
  const claim = open()
  expect(recoveryFor(scope, viewer).id).toBe(claim)
  expect(() => open()).toThrow()
  expect(() => call(owner, 'unarchive')).toThrow()
  const intent = {
    actor: editor,
    recipient: editor,
    space: scope,
    epoch: access(editor, scope).epoch,
    recovery: claim,
  }
  expect(() => checkRecovery(intent)).toThrow()
  const row = one('SELECT * FROM loss_cases WHERE id=?', claim)
  expect(row.ready - row.opened).toBe(72 * 3600000)
  run('UPDATE loss_cases SET ready=0 WHERE id=?', claim)
  expect(() => checkRecovery({ ...intent, actor: viewer })).toThrow()
  applyRecovery(intent, invalidate)
  expect(access(editor, scope).role).toBe('owner')
  expect(access(editor, scope).model).toBeNull()
  expect(() => access(owner, scope)).toThrow()
  expect(() => applyRecovery(intent, invalidate)).toThrow()
  expect(one('SELECT former,successor FROM transfers WHERE id=?', claim)).toEqual({
    former: owner,
    successor: editor,
  })
})
test('loss without a plan stays read-only, veto works, departed editors lose eligibility', () => {
  for (const mode of ['none', 'veto', 'leave', 'expired']) {
    const { owner, editor, scope, nominate, open, call } = fixture()
    if (mode !== 'none') applyRecovery(nominate, invalidate)
    const claim = open()
    if (mode === 'leave') call(editor, 'leave')
    if (mode === 'veto') {
      expect(() => call(owner, 'veto', { id: claim })).toThrow()
      applyRecovery({ ...nominate, epoch: access(owner, scope).epoch, recovery: 'veto:' + claim }, invalidate)
    }
    run(
      'UPDATE loss_cases SET ready=0,expires=? WHERE id=?',
      mode === 'expired' ? 1 : Date.now() + 60000,
      claim,
    )
    expect(() =>
      checkRecovery({
        actor: editor,
        recipient: editor,
        space: scope,
        epoch: access(owner, scope).epoch,
        recovery: claim,
      }),
    ).toThrow()
    expect(access(owner, scope).archived).toBe(1)
    if (mode !== 'veto') expect(() => call(owner, 'unarchive')).toThrow()
    else call(owner, 'unarchive')
  }
})

test('an unaccepted proposal cannot transfer the Space or survive replacement', () => {
  const { owner, editor, viewer, scope, nominate } = fixture()
  applyRecovery(nominate, invalidate)
  const proposal = recoveryFor(scope, editor).proposal
  const consent = { ...nominate, actor: editor, recovery: 'consent:' + proposal }
  expect(() => applyRecovery({ ...consent, actor: viewer }, invalidate)).toThrow()
  applyRecovery({ ...nominate, recovery: 'remove:' + proposal }, invalidate)
  applyRecovery(nominate, invalidate)
  expect(() => applyRecovery(consent, invalidate)).toThrow()
  const claim = declareLoss(scope, 'Reported offline', invalidate)
  expect(recoveryFor(scope, editor).editor).toBeNull()
  expect(() =>
    applyRecovery({ ...consent, epoch: access(editor, scope).epoch, recovery: claim }, invalidate),
  ).toThrow()
  expect(access(owner, scope).role).toBe('owner')
})
