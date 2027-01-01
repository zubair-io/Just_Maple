import { expect, test } from 'bun:test'
import './home'
const { all, db, id, one, run } = await import('../../src/server/store')
const { expireDenials, recordDenial } = await import('../../src/server/denials')
const { command } = await import('../../src/server/api')

test('only the owner can set a model, even when the selected model is unchanged', () => {
  const actor = id(),
    guest = id()
  for (const person of [actor, guest]) run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Member')
  const scope = (command(actor, { action: 'create', key: id(), scope: actor, name: 'Notebook' }) as any).id
  const data = { action: 'model', scope, model: 'local' }
  command(actor, { ...data, key: id() })
  for (const role of ['viewer', 'editor']) {
    run('INSERT OR REPLACE INTO members VALUES(?,?,?)', scope, guest, role)
    const key = id()
    expect(() => command(guest, { ...data, key })).toThrow('Insufficient permissions')
    expect(one('SELECT id FROM commands WHERE id=?', key)).toBeNull()
    expect(one("SELECT id FROM events WHERE scope=? AND actor=? AND kind='model'", scope, guest)).toBeNull()
  }
})
test('lookup failures and conflicts have stable tags without raw data or arbitrary labels', () => {
  const marker = 'SENSITIVE-' + id()
  const data = { actor: marker, body: { scope: marker, action: marker, key: marker, body: marker } }
  const cursor = one('SELECT COALESCE(MAX(id),0) n FROM denial_audit').n
  for (const status of [400, 401, 403, 404, 409, 500]) recordDenial(data, '/' + marker, status)
  recordDenial({}, '/command', 403)
  const items = all('SELECT * FROM denial_audit WHERE id>? ORDER BY id', cursor)
  expect(items.map((d) => d.status)).toEqual([403, 404, 409])
  expect(new Set(items.map((d) => d.actor)).size).toBe(1)
  expect(new Set([items[0].scope, items[0].actor, items[0].correlation]).size).toBe(3)
  expect(items[0].operation).toBe('other')
  expect(JSON.stringify(items)).not.toContain(marker)
})
test('age and size limits keep denial data bounded without changing the shared cursor', () => {
  const before = one('SELECT MAX(id) AS n FROM events').n
  const now = Date.now()
  db.transaction(() => {
    run('DELETE FROM denial_audit')
    run(
      `WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<10001)
 INSERT INTO denial_audit(at,status,actor,operation) SELECT ?,403,'fixture','role' FROM rows`,
      now,
    )
    expect(one('SELECT COUNT(*) n FROM denial_audit').n).toBe(10000)
    expireDenials(now + 90 * 86400000 - 1)
    expect(one('SELECT COUNT(*) n FROM denial_audit').n).toBe(10000)
    expireDenials(now + 90 * 86400000)
    expect(one('SELECT COUNT(*) n FROM denial_audit').n).toBe(0)
  })()
  expect(one('SELECT MAX(id) AS n FROM events').n).toBe(before)
})
