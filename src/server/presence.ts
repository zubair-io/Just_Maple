import { access, all, db, one, requireThat, run, word } from './store'
import { notebookHost } from './notebook-plugin'

// Activity belongs to this server process only. A restart drops all signals.
// A short-lived stop marker prevents delayed updates from relighting a tab.
db.exec(`CREATE TEMP TABLE IF NOT EXISTS presence(
 session TEXT, tab TEXT, space TEXT, doc TEXT, epoch INTEGER,
 sequence INTEGER, editing INTEGER, expires INTEGER,
 PRIMARY KEY(session,tab));
 CREATE INDEX IF NOT EXISTS temp.presence_scope ON presence(space,expires);`)

export function presence(me: { id: string; session: string }, space: string, b: any, now = Date.now()) {
  const current = access(me.id, space, 'editor')
  requireThat(space !== me.id && current.epoch === b.epoch, 'Access changed', 409)
  requireThat(
    one('SELECT 1 FROM sessions WHERE id=? AND person=? AND expires>?', me.session, me.id, Date.now()),
    'Sign in again',
    401,
  )
  const doc = word(b.doc),
    tab = word(b.tab)
  const document = one('SELECT 1 FROM documents WHERE space=? AND id=?', space, doc)
  const notebook = one(`SELECT 1 FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
    WHERE p.id=? AND n.space=? AND EXISTS(SELECT 1 FROM plugin_grants g
      WHERE g.space=? AND g.plugin='notebooks' AND g.command='save' AND g.version=?)`,
    doc, space, space, notebookHost.manifest('notebooks').version)
  requireThat(document || notebook)
  requireThat(
    typeof b.editing === 'boolean' && Number.isSafeInteger(b.sequence) && b.sequence > 0,
    'Invalid activity',
    400,
  )
  run('DELETE FROM temp.presence WHERE expires<=?', now)
  run(
    `INSERT INTO temp.presence VALUES(?,?,?,?,?,?,?,?)
 ON CONFLICT(session,tab) DO UPDATE SET space=excluded.space,doc=excluded.doc,epoch=excluded.epoch,
 sequence=excluded.sequence,editing=excluded.editing,expires=excluded.expires
 WHERE excluded.sequence>presence.sequence`,
    me.session,
    tab,
    space,
    doc,
    current.epoch,
    b.sequence,
    b.editing ? 1 : 0,
    now + 45000,
  )
}

// Read through the current grant, session and policy on every snapshot.
// Never disclose device handles or duplicate a person with several tabs.
export function visibleEditors(actor: string, space: string) {
  access(actor, space)
  const byDocument = new Map<string, string[]>()
  const now = Date.now()
  for (const row of all(
    `SELECT DISTINCT e.doc,p.id,p.name FROM temp.presence e
 JOIN spaces s ON s.id=e.space AND s.archived=0 AND s.epoch=e.epoch
 JOIN sessions a ON a.id=e.session AND a.expires>?
 JOIN people p ON p.id=a.person AND p.active=1
 JOIN members m ON m.space=e.space AND m.person=p.id AND m.role IN ('owner','editor')
 WHERE e.space=? AND e.expires>? AND e.editing=1 AND p.id<>? ORDER BY p.name,p.id`,
    now,
    space,
    now,
    actor,
  )) {
    const names = byDocument.get(row.doc) || []
    names.push(row.name)
    byDocument.set(row.doc, names)
  }
  return byDocument
}
