import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

test('an earlier local notebook database gains source links and nullable erased revisions', () => {
  const home = mkdtempSync(tmpdir() + '/jm-notebook-upgrade-')
  const env = { ...process.env, JM_DATA: home, JM_ORIGIN: 'http://localhost:4381' }
  try {
    const schema = `CREATE TABLE notebooks(id TEXT PRIMARY KEY,space TEXT,title TEXT,created_by TEXT);
      CREATE TABLE notebook_pages(id TEXT PRIMARY KEY,notebook TEXT,parent TEXT,position INTEGER,title TEXT,head INTEGER);
      CREATE TABLE notebook_revisions(page TEXT,version INTEGER,title TEXT,tree TEXT NOT NULL,actor TEXT,at INTEGER,PRIMARY KEY(page,version));
      INSERT INTO notebooks VALUES('book','space','Before','person');
      INSERT INTO notebook_pages VALUES('page','book',NULL,1,'Draft',1);
      INSERT INTO notebook_revisions VALUES('page',1,'Draft','{}','person',1)`
    const old = spawnSync('bun', ['-e', `
      import { Database } from 'bun:sqlite'
      const db = new Database(process.env.JM_DATA + '/app.sqlite')
      db.exec(${JSON.stringify(schema)})
    `], { env, encoding: 'utf8' })
    expect(old.status).toBe(0)
    const upgraded = spawnSync('bun', ['-e', `
      const { db } = await import('./src/server/store.ts')
      await import('./src/server/notebooks.ts')
      db.query('UPDATE notebook_revisions SET tree=NULL WHERE page=?').run('page')
      const source = db.query("SELECT 1 FROM pragma_table_info('notebook_pages') WHERE name='source_document'").get()
      const revision = db.query('SELECT tree FROM notebook_revisions WHERE page=?').get('page')
      if (!source || revision.tree !== null) process.exit(1)
    `], { env, encoding: 'utf8' })
    expect(upgraded.status).toBe(0)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
