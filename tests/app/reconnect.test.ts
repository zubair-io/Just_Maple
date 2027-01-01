import { expect, test } from 'bun:test'
import './home'
import { allowedRequest, purgeChanged } from '../../src/web/drafts'
const { one, id, run } = await import('../../src/server/store')
const { draftKey } = await import('../../src/server/auth')

test('draft recovery stays with one authenticated session and disappears on revocation', () => {
  const person = id(),
    credential = id()
  const sessions = [id(), id()]
  for (const session of sessions)
    run('INSERT INTO sessions VALUES(?,?,?,?)', session, person, credential, Date.now() + 60000)
  const [a, b] = sessions.map((session) => draftKey({ session }))
  expect(a).not.toBe(b)
  expect(draftKey({ session: sessions[0] })).toBe(a)
  run('DELETE FROM sessions WHERE id=?', sessions[0])
  expect(one('SELECT 1 FROM draft_keys WHERE session=?', sessions[0])).toBeNull()
  expect(draftKey({ session: sessions[1] })).toBe(b)
})

const owner = { id: 'me', role: 'owner', epoch: 1 }
const shared = { id: 'room', role: 'editor', epoch: 3, archived: false }
const state = { person: owner, devices: [{ current: 1, handle: 'device' }], sections: [owner, shared] }
const request = { person: 'me', device: 'device', scope: 'room', epoch: 3 }
test('reconnect checks both audiences, old devices and fresh grant epochs before sending', () => {
  expect(allowedRequest(request, state)).toBeTrue()
  for (const change of [{ device: 'earlier' }, { person: 'someone' }, { epoch: 2 }, { scope: 'removed' }])
    expect(allowedRequest({ ...request, ...change }, state)).toBeFalsy()
  const reader = { ...request, scope: 'me', reader: 'room', readerEpoch: 3 }
  for (const change of [{ role: 'viewer' }, { archived: true }, { epoch: 4 }, { id: 'another' }]) {
    const next = { ...state, sections: [owner, { ...shared, ...change }] }
    expect(allowedRequest(request, next)).toBeFalsy()
    expect(!!allowedRequest(reader, next)).toBe(change.role === 'viewer')
  }
})
test('revocation purges hidden shared and private reader drafts even while another Space is open', () => {
  for (const change of [{ role: 'viewer' }, { archived: true }, { epoch: 4 }, { id: 'another' }]) {
    const drafts = {
      me: 'keep',
      room: 'shared',
      'private:room:': 'reader',
      'private:room:job': 'follow up',
      'private:other:': 'keep too',
    }
    purgeChanged(drafts, state.sections, [owner, { ...shared, ...change }])
    expect(drafts).toEqual({ me: 'keep', 'private:other:': 'keep too' })
  }
})

test('an unresolved or selected destination cannot silently move to a replacement Space', () => {
  const room = { ...shared, name: 'Family' }
  const initial = { ...state, sections: [owner, room] }
  const ask = { ...request, scope: 'me' }
  for (const step of [
    { waiting: { options: [room] } },
    { bindings: { source: room } },
    { bindings: { target: room } },
    { bindings: { target: { ...owner, source: room } } },
  ]) {
    const pending = { ...ask, ...step }
    expect(allowedRequest(pending, initial)).toBeTrue()
    for (const change of [{ archived: true }, { epoch: 4 }, { id: 'replacement' }, { name: 'Renamed' }]) {
      expect(allowedRequest(pending, { ...state, sections: [owner, { ...room, ...change }] })).toBeFalse()
    }
  }
})
