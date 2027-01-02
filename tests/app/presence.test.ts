import { test, expect } from 'bun:test'
import './home'
const { id, run, one, db } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { presence } = await import('../../src/server/presence')
const { createNotebook, savePage } = await import('../../src/server/notebooks')
const { notebookHost } = await import('../../src/server/notebook-plugin')
function member(name: string) {
  const me = { id: id(), name, active: 1, session: id() }
  run('INSERT INTO people VALUES(?,?,1,NULL)', me.id, name)
  run('INSERT INTO sessions VALUES(?,?,?,?)', me.session, me.id, id(), Date.now() + 600000)
  return me
}
const owner = member('Rob'),
  editor = member('Alex'),
  viewer = member('Lou')
function call(action: string, scope: string, props: any = {}): any {
  return command(owner.id, { action, scope, key: id(), ...props })
}
function fixture() {
  const space = call('create', owner.id, { name: 'Writing' }).id
  run("INSERT INTO members VALUES(?,?,'editor'),(?,?,'viewer')", space, editor.id, space, viewer.id)
  const doc = call('save', space, { title: 'Story', body: 'Once', base: 0 }).id
  const data = { doc, editing: true, epoch: 1, tab: id(), sequence: 1 }
  const editors = () => snapshot(viewer).sections.find((s: any) => s.id === space).docs[0].editors
  return { space, data, editors }
}
test('presence is advisory, scoped and expires without leaving durable activity', () => {
  const { space, data, editors } = fixture()
  const events = () => one('SELECT COUNT(*) n FROM events WHERE scope=?', space).n
  const count = events()
  expect(editors()).toEqual([])
  expect(() => presence(viewer, space, data)).toThrow()
  expect(() => presence(editor, fixture().space, data)).toThrow()
  const now = Date.now()
  presence(editor, space, data, now - 46000)
  expect(editors()).toEqual([])
  presence(editor, space, { ...data, sequence: 2 })
  expect(editors()).toEqual(['Alex'])
  expect(events()).toBe(count)
  expect(one('SELECT count(*) n FROM messages WHERE scope=?', space).n).toBe(0)
  expect(db.query("SELECT 1 FROM main.sqlite_master WHERE name='presence'").get()).toBeNull()
})
test('multiple tabs deduplicate, late pulses cannot override stop and a lost session disappears', () => {
  const { space, data, editors } = fixture()
  const second = { ...data, tab: id() }
  presence(editor, space, data)
  presence(editor, space, second)
  expect(editors()).toEqual(['Alex'])
  presence(editor, space, { ...data, editing: false, sequence: 2 })
  expect(editors()).toEqual(['Alex'])
  presence(editor, space, { ...second, editing: false, sequence: 2 })
  presence(editor, space, data)
  expect(editors()).toEqual([])
  const session = id()
  run('INSERT INTO sessions VALUES(?,?,?,?)', session, editor.id, id(), Date.now() + 60000)
  presence({ ...editor, session }, space, { ...data, tab: id() })
  expect(editors()).toEqual(['Alex'])
  run('DELETE FROM sessions WHERE id=?', session)
  expect(editors()).toEqual([])
})
test('demotion, removal and archive invalidate old heartbeats', () => {
  for (const action of ['viewer', 'remove', 'archive']) {
    const { space, data, editors } = fixture()
    presence(editor, space, data)
    if (action === 'archive') call('archive', space, { epoch: 1 })
    else call('role', space, { person: editor.id, role: action })
    expect(editors()).toEqual([])
    expect(() => presence(editor, space, { ...data, sequence: 2 })).toThrow()
    if (action === 'viewer') call('role', space, { person: editor.id, role: 'editor' })
    if (action === 'archive') call('unarchive', space, { epoch: 2 })
    expect(editors()).toEqual([])
    expect(() => presence(editor, space, { ...data, sequence: 3 })).toThrow()
  }
})
test('notebook editing presence is scoped to a granted page and ends on revocation', () => {
  const { space, data } = fixture()
  const book = createNotebook(owner.id, space, 1, 'Plans', id())
  const page = savePage(owner.id, space, 1, book.id, null, 0, 'Shared page',
    { schema: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] } }, id())
  const pulse = { ...data, doc: page.id }
  presence(editor, space, pulse)
  const visible = () => snapshot(viewer).sections.find((s: any) => s.id === space).editing[page.id]
  expect(visible()).toEqual(['Alex'])
  expect(() => presence(editor, space, { ...pulse, doc: id(), sequence: 2 })).toThrow()
  notebookHost.setGrant(owner.id, space, 1, 'notebooks', ['save'])
  presence(editor, space, { ...pulse, epoch: 2, sequence: 2 })
  expect(visible()).toBeUndefined()
  call('role', space, { person: editor.id, role: 'viewer' })
  expect(visible()).toBeUndefined()
  expect(() => presence(editor, space, { ...pulse, sequence: 2 })).toThrow()
})
