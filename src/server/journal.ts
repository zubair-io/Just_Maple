import type { Database } from 'bun:sqlite'
import { existsSync, closeSync, openSync } from 'node:fs'

// Keep only identifiers, authorization facts, usage and effect receipts.
// Never record document, message or note bodies, key material or model prompts.
const fields = {
  commands: 'actor id',
  erasures: 'kind ref version operation',
  members: 'space person role',
  credentials: 'id person counter',
  people: 'id active',
  spaces: 'id epoch archived',
  notes: 'id scope version',
  suppressed: 'job',
  jobs: 'id generation state receipt',
  judgments: 'job version',
  revisions: 'doc version operation',
  messages: 'id scope',
  calls: 'attempt job generation actor payer credential_owner model kind started period ceiling actual finished slot cleared remote',
  allowances: 'scope ceiling',
  provider_shares: 'space connection',
  provider_activity: 'id space actor action at',
  viewer_limits: 'scope ceiling',
  viewer_reads: 'attempt scope person period',
  tariffs: 'scope version model owner inputRate outputRate fixed cap',
  charges: 'attempt scope period version maximum',
  settlements: 'attempt version kind amount delta at actor',
}
type Table = keyof typeof fields

export function attachJournal(
  db: Database,
  path: string,
  origin: string,
  tables = Object.keys(fields) as Table[],
  reviewedOriginal = false,
) {
  const present = db.query("SELECT 1 FROM sqlite_master WHERE name='recovery_cursor'").get()
  if (!!present !== existsSync(path))
    throw Error('Recovery journal or home is missing. Reconcile before starting.')
  // An old, populated file without a cursor could be a stale backup. Never
  // silently adopt one as authoritative during a normal server launch.
  if (
    !present &&
    !reviewedOriginal &&
    tables.includes('people') &&
    db.query('SELECT 1 FROM people LIMIT 1').get()
  )
    throw Error('Existing unjournaled home. Review the original before migration.')
  if (!present) closeSync(openSync(path, 'wx', 0o600))
  db.query('ATTACH DATABASE ? AS safety').run(path)
  db.exec('PRAGMA safety.synchronous=FULL')
  if (!present) {
    const install = crypto.randomUUID()
    db.transaction(() => {
      db.exec(`CREATE TABLE recovery_cursor(installation TEXT PRIMARY KEY,seq INTEGER,tip TEXT);
        CREATE TABLE safety.recovery_identity(installation TEXT PRIMARY KEY,origin TEXT,format INTEGER);
        CREATE TABLE safety.recovery_events(seq INTEGER PRIMARY KEY,kind TEXT,payload TEXT,tip TEXT);`)
      db.query('INSERT INTO recovery_cursor VALUES(?,0,?)').run(install, install)
      db.query('INSERT INTO safety.recovery_identity VALUES(?,?,1)').run(install, origin)
    }).immediate()
  }
  db.function('journal_digest', (value: string) => new Bun.CryptoHasher('sha256').update(value).digest('hex'))
  const valid = db
    .query(
      `SELECT 1 FROM recovery_cursor c JOIN safety.recovery_identity i USING(installation)
    WHERE i.origin=? AND i.format=1 AND c.seq=(SELECT count(*) FROM safety.recovery_events)
    AND c.tip=coalesce((SELECT tip FROM safety.recovery_events ORDER BY seq DESC LIMIT 1),i.installation)
    AND c.seq=coalesce((SELECT max(seq) FROM safety.recovery_events),0)`,
    )
    .get(origin)
  if (!valid) throw Error('Recovery journal mismatch. Reconcile before starting.')
  // TEMP triggers can update an attached store. A split commit across SQLite
  // files is possible after a machine crash. Refuse a mismatched cursor above.
  for (const table of tables) {
    for (const op of ['insert', 'update', 'delete']) {
      const kind = table + '.' + op
      const ref = op === 'delete' ? 'old' : 'new'
      const columns = fields[table]
        .split(' ')
        .map((k) => "'" + k + "'," + ref + '.' + k)
        .join(',')
      db.exec(`CREATE TEMP TRIGGER journal_${table}_${op} AFTER ${op} ON main.${table}
      BEGIN
        INSERT INTO recovery_events
        SELECT seq+1,'${kind}',json_object(${columns}),
          journal_digest(tip||':'||(seq+1)||':${kind}:'||json_object(${columns})) FROM recovery_cursor;
        UPDATE recovery_cursor SET seq=seq+1,tip=(SELECT tip FROM recovery_events ORDER BY seq DESC LIMIT 1);
      END;`)
    }
  }
}
