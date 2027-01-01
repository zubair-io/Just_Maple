import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

export async function trial(owner, editor) {
  const db = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  const marker = 'DO-NOT-LOG-' + crypto.randomUUID()
  const post = (page, path, data = {}) =>
    page.evaluate(
      async ({ path, data }) => {
        const r = await fetch('/' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
        return { status: r.status, data: await r.json() }
      },
      { path, data },
    )
  const snapshot = async (page) => (await post(page, 'state')).data
  const state = await snapshot(editor)
  const actor = state.person.id
  const space = state.sections.find((s) => s.name === 'Notebooks')
  const command = (page, action, data = {}) =>
    post(page, 'command', { key: crypto.randomUUID(), scope: space.id, epoch: space.epoch, action, ...data })
  const unchanged = () =>
    [
      'members',
      'documents',
      'revisions',
      'messages',
      'jobs',
      'notes',
      'invitations',
      'commands',
      'events',
      'spaces',
    ].map((table) => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all())
  try {
    const before = unchanged()
    assert.equal((await command(editor, 'role', { person: actor, role: 'owner' })).status, 403)
    assert.deepEqual(unchanged(), before)
    assert.equal(
      (await command(editor, 'save', { title: 'Authorized', base: 0, body: 'Allowed' })).status,
      200,
    )
    assert.equal((await command(owner, 'role', { person: actor, role: 'viewer' })).status, 200)
    const viewer = (await snapshot(editor)).sections.find((s) => s.id === space.id)
    assert.equal(viewer.role, 'viewer')
    const stable = unchanged()
    const attack = { title: marker, body: marker, base: 0, epoch: viewer.epoch, key: crypto.randomUUID() }
    for (const [action, extra] of [
      ['save', {}],
      ['save', {}],
      ['note', {}],
      ['ask', { text: marker }],
      ['invite', { role: 'editor' }],
      ['model', { model: space.model }],
      [marker, {}],
    ]) {
      const result = await command(editor, action, { ...attack, ...extra })
      assert.equal(result.status, 403, action === marker ? 'unknown action' : action)
      assert.ok(!JSON.stringify(result).includes(marker))
    }
    assert.equal((await command(editor, 'save', { body: marker })).status, 409)
    assert.deepEqual(unchanged(), stable)
    assert.equal(
      (await command(owner, 'role', { epoch: viewer.epoch, person: actor, role: 'remove' })).status,
      200,
    )
    const removed = unchanged()
    assert.equal((await command(editor, 'save', attack)).status, 404)
    assert.deepEqual(unchanged(), removed)
    const audit = db.prepare('SELECT * FROM denial_audit ORDER BY id').all()
    assert.deepEqual(
      audit.map((r) => r.status),
      [403, ...Array(7).fill(403), 409, 404],
    )
    assert.equal(audit[0].operation, 'role')
    assert.equal(audit[7].operation, 'other')
    assert.equal(audit[1].correlation, audit[2].correlation)
    assert.notEqual(audit[1].correlation, audit[0].correlation)
    assert.equal(new Set(audit.map((r) => r.actor)).size, 1)
    assert.ok(!JSON.stringify(audit).includes(marker))
    for (const raw of [actor, space.id, attack.key, space.model])
      assert.ok(!JSON.stringify(audit).includes(raw))
    for (const p of [owner, editor]) assert.ok(!JSON.stringify(await snapshot(p)).includes(audit[0].actor))
    console.log(
      'Editor write accepted and self-promotion rejected. Viewer writes, stale grant and removed access rejected. Ten redacted records stayed local.',
    )
  } finally {
    db.close()
  }
}
