import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
export const dir = process.env.JM_DATA || '.local/home'
mkdirSync(dir, { recursive: true, mode: 0o700 })
export const origin = process.env.JM_ORIGIN || 'http://localhost:4381'
const home = new URL(origin)
if (home.origin !== origin || (home.protocol !== 'https:' && home.hostname !== 'localhost'))
  throw Error('Invalid home')
export const db = new Database(dir + '/app.sqlite', { create: true, strict: true })
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=3000;
CREATE TABLE IF NOT EXISTS config(origin TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS people(id TEXT PRIMARY KEY,name TEXT,active INTEGER,model TEXT);
CREATE TABLE IF NOT EXISTS credentials(id TEXT PRIMARY KEY,person TEXT,key BLOB,counter INTEGER);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,person TEXT,credential TEXT,expires INTEGER);
CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,name TEXT,icon TEXT,epoch INTEGER,model TEXT,archived INTEGER);
CREATE TABLE IF NOT EXISTS members(space TEXT,person TEXT,role TEXT,PRIMARY KEY(space,person));
CREATE TABLE IF NOT EXISTS invitations(id TEXT PRIMARY KEY,digest TEXT UNIQUE,space TEXT,owner TEXT,role TEXT,expires INTEGER,claimant TEXT);
CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,space TEXT,title TEXT,head INTEGER);
CREATE TABLE IF NOT EXISTS revisions(doc TEXT,version INTEGER,body TEXT,actor TEXT,operation TEXT UNIQUE,PRIMARY KEY(doc,version));
CREATE TABLE IF NOT EXISTS revision_info(doc TEXT,version INTEGER,at INTEGER,restored INTEGER,PRIMARY KEY(doc,version));
CREATE TRIGGER IF NOT EXISTS record_version AFTER INSERT ON revisions BEGIN
 INSERT INTO revision_info VALUES(new.doc,new.version,unixepoch()*1000,NULL);
END;
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,scope TEXT,actor TEXT,text TEXT,answer TEXT,job TEXT,protected TEXT,at INTEGER);
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,actor TEXT,scope TEXT,source TEXT,target TEXT,kind TEXT,prompt TEXT,state TEXT,
  generation INTEGER,created INTEGER,updated INTEGER,detail TEXT,model TEXT,epoch INTEGER,targetEpoch INTEGER,
  findings TEXT,usage TEXT,base INTEGER,doc TEXT,selected TEXT,receipt TEXT,attempt TEXT,inputs TEXT);
CREATE TABLE IF NOT EXISTS commands(actor TEXT,id TEXT,hash TEXT,result TEXT,PRIMARY KEY(actor,id));
CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,scope TEXT,actor TEXT,source TEXT,body TEXT,version INTEGER);
CREATE TABLE IF NOT EXISTS aliases(space TEXT,name TEXT,PRIMARY KEY(space,name));
CREATE TABLE IF NOT EXISTS review_parts(
 job TEXT, ordinal INTEGER, generation INTEGER, manifest TEXT, evidence TEXT, usage TEXT,
 PRIMARY KEY(job,ordinal), UNIQUE(job,generation));
CREATE TRIGGER IF NOT EXISTS cancel_review AFTER UPDATE OF state ON jobs WHEN NEW.state='cancelled'
BEGIN DELETE FROM review_parts WHERE job=NEW.id; END;
CREATE TABLE IF NOT EXISTS evidence(job TEXT,ref TEXT,PRIMARY KEY(job,ref));
CREATE INDEX IF NOT EXISTS byRef ON evidence(ref);
CREATE TABLE IF NOT EXISTS suppressed(job TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS note_history(note TEXT,version INTEGER,actor TEXT,body TEXT,at INTEGER,PRIMARY KEY(note,version));
INSERT OR IGNORE INTO note_history SELECT n.id,n.version,n.actor,n.body,m.at FROM notes n LEFT JOIN messages m ON n.source=m.id WHERE n.body IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS remembered AFTER INSERT ON notes BEGIN
 INSERT INTO note_history VALUES(new.id,new.version,new.actor,new.body,unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS corrected AFTER UPDATE ON notes WHEN new.body IS NOT NULL BEGIN
 INSERT INTO note_history VALUES(new.id,new.version,new.actor,new.body,unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS forgotten AFTER UPDATE ON notes WHEN new.body IS NULL BEGIN
 DELETE FROM note_history WHERE note=new.id;
END;
CREATE TRIGGER IF NOT EXISTS revoke_private AFTER DELETE ON members BEGIN
 INSERT OR IGNORE INTO suppressed SELECT id FROM jobs WHERE actor=old.person AND scope=old.person AND source=old.space;
END;
CREATE INDEX IF NOT EXISTS bySource ON notes(source);
CREATE INDEX IF NOT EXISTS byJob ON messages(job);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT,kind TEXT,actor TEXT,at INTEGER);
CREATE INDEX IF NOT EXISTS byScope ON messages(scope,at);
CREATE INDEX IF NOT EXISTS byActor ON jobs(actor,updated);
`)
export const all = (q: string, ...args: any[]): any[] => db.query(q).all(...args)
export const one = (q: string, ...args: any[]): any => db.query(q).get(...args)
export const run = (q: string, ...args: any[]) => db.query(q).run(...args)
if (!one('SELECT * FROM config')) run('INSERT INTO config VALUES(?)', origin)
if (!one('SELECT * FROM config WHERE origin=?', origin)) throw Error('This store belongs to a different home')
export const id = () => crypto.randomUUID()
export const secret = () => Bun.randomUUIDv7() + id()
export const hash = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex')
export class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message)
  }
}
export function requireThat(ok: unknown, message = 'Unavailable', status = 404): asserts ok {
  if (!ok) throw new Problem(message, status)
}
export function word(v: unknown, max = 100) {
  requireThat(typeof v === 'string' && v.trim() && v.length <= max, 'Check the text and length', 400)
  return v.trim()
}
export function access(actor: string, scope: string, level = 'viewer') {
  if (actor === scope)
    return one("SELECT *, 'owner' role, 1 epoch FROM people WHERE id=? AND active=1", actor)
  const row = one(
    'SELECT s.*,m.role FROM spaces s JOIN members m ON s.id=m.space WHERE s.id=? AND m.person=?',
    scope,
    actor,
  )
  requireThat(row)
  requireThat(level === 'viewer' || !row.archived, 'Archived space', 409)
  requireThat(
    level === 'viewer' || row.role === 'owner' || (level === 'editor' && row.role === 'editor'),
    'Insufficient permissions',
    403,
  )
  return row
}
export const event = (actor: string, scope: string, kind: string) =>
  run('INSERT INTO events(scope,kind,actor,at) VALUES(?,?,?,?)', scope, kind, actor, Date.now())
export function spaces(actor: string) {
  return all(
    'SELECT s.*,m.role FROM spaces s JOIN members m ON s.id=m.space WHERE m.person=? ORDER BY s.rowid',
    actor,
  )
}
export function append(
  actor: string,
  scope: string,
  text: string,
  job: string | null = null,
  answer: string | null = null,
  protectedId: string | null = null,
) {
  const key = id()
  run(
    'INSERT INTO messages VALUES(?,?,?,?,?,?,?,?)',
    key,
    scope,
    actor,
    text,
    answer,
    job,
    protectedId,
    Date.now(),
  )
  event(actor, scope, 'message')
  return key
}
export function documentHeads(scope: string) {
  return all(
    'SELECT d.*,r.body,r.actor FROM documents d JOIN revisions r ON r.doc=d.id AND r.version=d.head WHERE space=? ORDER BY d.rowid',
    scope,
  )
}
export function save(
  actor: string,
  space: string,
  doc: string,
  base: number,
  title: string,
  body: string,
  operation: string,
) {
  access(actor, space, 'editor')
  requireThat(actor !== space, 'Select a Space', 400)
  const current = one('SELECT * FROM documents WHERE id=? AND space=?', doc, space)
  requireThat(
    (current?.head ?? 0) === base,
    'Document changed. Compare the current version before saving.',
    409,
  )
  if (!current) run('INSERT INTO documents VALUES(?,?,?,0)', doc, space, word(title))
  word(body, 2097152)
  run('INSERT INTO revisions VALUES(?,?,?,?,?)', doc, base + 1, body, actor, operation)
  run('UPDATE documents SET head=head+1 WHERE id=? AND head=?', doc, base)
  event(actor, space, 'revision')
  return base + 1
}
