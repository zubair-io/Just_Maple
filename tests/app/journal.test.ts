import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Database } from 'bun:sqlite'
import { attachJournal } from '../../src/server/journal'

test('a revoked grant is recorded outside the home and cannot be lost on rollback or stale startup', () => {
  const root = mkdtempSync(tmpdir() + '/jm-log-')
  const d = new Database(root + '/app.sqlite')
  const path = root + '/authority.sqlite'
  try {
    d.exec('CREATE TABLE members(space, person, role)')
    attachJournal(d, path, 'http://localhost:4381', ['members'])
    d.exec("INSERT INTO members VALUES('a','b','editor')")
    d.exec('BEGIN; DELETE FROM members; ROLLBACK')
    expect(d.query('SELECT count(*) n FROM recovery_events').get()).toEqual({ n: 1 })
    d.exec('DELETE FROM members')
    const external = new Database(path, { readonly: true })
    expect(external.query('SELECT kind FROM recovery_events ORDER BY seq').all()).toEqual([
      { kind: 'members.insert' },
      { kind: 'members.delete' },
    ])
    external.close()
    d.exec('UPDATE recovery_cursor SET seq=0')
    d.close()
    const restored = new Database(root + '/app.sqlite')
    expect(() => attachJournal(restored, path, 'http://localhost:4381', ['members'])).toThrow()
    restored.close()
  } finally {
    d.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('populated legacy homes require an explicit baseline and a missing journal cannot be replaced', () => {
  const root = mkdtempSync(tmpdir() + '/jm-log-')
  const d = new Database(root + '/app.sqlite')
  const path = root + '/authority.sqlite'
  try {
    d.exec("CREATE TABLE people(id,active); INSERT INTO people VALUES('a',1)")
    expect(() => attachJournal(d, path, 'http://localhost:4381', ['people'])).toThrow('Existing unjournaled')
    attachJournal(d, path, 'http://localhost:4381', ['people'], true)
    d.exec('UPDATE people SET active=0')
    d.close()
    const current = new Database(root + '/app.sqlite')
    expect(() => attachJournal(current, path + '.other', 'http://localhost:4381', ['people'], true)).toThrow(
      'missing',
    )
    current.close()
  } finally {
    d.close()
    rmSync(root, { recursive: true, force: true })
  }
})
