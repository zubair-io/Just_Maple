import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

test('existing Space connections become account-owned shares on startup', () => {
  const home = mkdtempSync(tmpdir() + '/jm-provider-migration-')
  const db = new Database(home + '/app.sqlite')
  db.exec(`CREATE TABLE people(id TEXT PRIMARY KEY,name TEXT,active INTEGER,model TEXT);
    CREATE TABLE spaces(id TEXT PRIMARY KEY,name TEXT,icon TEXT,epoch INTEGER,model TEXT,archived INTEGER);
    CREATE TABLE members(space TEXT,person TEXT,role TEXT,PRIMARY KEY(space,person));
    CREATE TABLE provider_connections(scope TEXT PRIMARY KEY,endpoint TEXT NOT NULL,credential BLOB NOT NULL,version INTEGER NOT NULL);
    INSERT INTO people VALUES('person','Owner',1,NULL);
    INSERT INTO spaces VALUES('space','Old Space','book',1,'model',0);
    INSERT INTO members VALUES('space','person','owner');
    INSERT INTO provider_connections VALUES('space','https://old.example/v1',x'00',1);`)
  db.close()
  const source = new URL('../../src/server/providers.ts', import.meta.url).href
  const result = spawnSync('bun', ['-e', `import {binding,ownedConnections} from '${source}';
    console.log(JSON.stringify({binding:binding('space'),connections:ownedConnections('person')}))`], {
    env: { ...process.env, JM_DATA: home }, encoding: 'utf8',
  })
  expect(result.status).toBe(0)
  const migrated = JSON.parse(result.stdout.trim())
  expect(migrated.binding.owner).toBe('person')
  expect(migrated.binding.configured).toBe(true)
  expect(migrated.connections[0].id).toBe('space')
})
