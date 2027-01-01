import { db, one, all, run, id, requireThat } from './store'
db.exec(`
CREATE TABLE IF NOT EXISTS key_labels(credential TEXT PRIMARY KEY, handle TEXT UNIQUE, label TEXT, created INTEGER);
CREATE TRIGGER IF NOT EXISTS label_key AFTER INSERT ON credentials BEGIN
  INSERT INTO key_labels VALUES(new.id,lower(hex(randomblob(16))),'Original passkey',unixepoch()*1000);
END;
CREATE TRIGGER IF NOT EXISTS remove_key AFTER DELETE ON credentials BEGIN
 DELETE FROM key_labels WHERE credential=old.id;
 DELETE FROM sessions WHERE credential=old.id;
END;`)
for (const key of all('SELECT id FROM credentials WHERE id NOT IN (SELECT credential FROM key_labels)'))
  run("INSERT OR IGNORE INTO key_labels VALUES(?,?,'Original passkey',NULL)", key.id, id())

export function passkeys(me: any) {
  return all(
    `SELECT l.handle,l.label,l.created,c.id=s.credential AS current FROM credentials c
 JOIN key_labels l ON l.credential=c.id JOIN sessions s ON s.person=c.person
 WHERE s.id=? AND c.person=? AND s.expires>? ORDER BY l.created`,
    me.session,
    me.id,
    Date.now(),
  )
}
export function activeKey(me: any, session: string) {
  requireThat(me?.active && me.session === session, 'Sign in again', 401)
  const current = one(
    'SELECT credential FROM sessions WHERE id=? AND person=? AND expires>?',
    session,
    me.id,
    Date.now(),
  )
  requireThat(current, 'Session expired', 401)
  return current.credential
}
export function removeKey(me: any, handle: string, current: string) {
  requireThat(
    run(
      `DELETE FROM credentials WHERE person=? AND id<>? AND id=(SELECT credential FROM key_labels WHERE handle=?)
 AND EXISTS(SELECT 1 FROM credentials WHERE id=? AND person=?)`,
      me.id,
      current,
      handle,
      current,
      me.id,
    ).changes,
    'Passkey unavailable',
    409,
  )
}
