import { access, all, db, hash, one, requireThat, run } from './store'
import type { PageTree } from './notebooks'
import './erasure'

db.exec(`
CREATE TABLE IF NOT EXISTS notebook_migrations(
  document TEXT PRIMARY KEY, space TEXT NOT NULL, page TEXT NOT NULL,
  source_head INTEGER NOT NULL, source_hash TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notebook_migration_revisions(
  document TEXT NOT NULL, source_version INTEGER NOT NULL, page TEXT NOT NULL,
  page_version INTEGER NOT NULL, source_hash TEXT NOT NULL,
  PRIMARY KEY(document,source_version));
CREATE TRIGGER IF NOT EXISTS erase_imported_revision AFTER INSERT ON erasures
WHEN new.kind='revision' BEGIN
  UPDATE notebook_revisions SET tree=NULL WHERE (page,version) IN
    (SELECT page,page_version FROM notebook_migration_revisions
      WHERE document=new.ref AND source_version=new.version);
  DELETE FROM notebook_fts WHERE (page,version) IN
    (SELECT page,page_version FROM notebook_migration_revisions
      WHERE document=new.ref AND source_version=new.version);
END;
`)

type LegacyRevision = {
  version: number; body: string | null; actor: string; at: number | null
}
type LegacyDocument = { id: string; title: string; head: number; rowid: number }
type Entry = {
  document: LegacyDocument
  revisions: LegacyRevision[]
  fingerprint: string
  status: 'ready' | 'imported' | 'changed' | 'unavailable' | 'too-large'
}

const notebookId = (space: string) => 'imported-' + hash(space).slice(0, 32)
const pageId = (document: string) => 'imported-' + hash(document).slice(0, 32)

// The old editor was a plain-text textarea. Hard breaks retain its literal
// lines, including Markdown characters that were never interpreted there.
export function legacyTree(body: string): PageTree {
  const content: Record<string, unknown>[] = []
  body.split('\n').forEach((line, index) => {
    if (index) content.push({ type: 'hardBreak' })
    if (line) content.push({ type: 'text', text: line })
  })
  return { schema: 1, doc: { type: 'doc', content: [{ type: 'paragraph', content }] } }
}

export function legacyText(tree: PageTree) {
  const content = (tree.doc.content[0] as any)?.content as any[] | undefined
  return (content ?? []).map((node) => node.type === 'hardBreak' ? '\n' : node.text ?? '').join('')
}

function entries(space: string): Entry[] {
  return all('SELECT rowid,id,title,head FROM documents WHERE space=? ORDER BY rowid', space)
    .map((document: LegacyDocument) => {
      const revisions = all(`SELECT r.version,r.body,r.actor,i.at FROM revisions r
        LEFT JOIN revision_info i ON i.doc=r.doc AND i.version=r.version
        WHERE r.doc=? ORDER BY r.version`, document.id) as LegacyRevision[]
      const fingerprint = hash(JSON.stringify([document.title, document.head, revisions]))
      const prior = one('SELECT source_head,source_hash FROM notebook_migrations WHERE document=?', document.id)
      const complete = revisions.length === document.head &&
        revisions.every((revision, index) => revision.version === index + 1 && revision.body !== null)
      const oversized = revisions.some((revision) => revision.body !== null &&
        JSON.stringify(legacyTree(revision.body)).length > 2_097_152)
      return { document, revisions, fingerprint,
        status: prior
          ? prior.source_head === document.head && prior.source_hash === fingerprint ? 'imported' : 'changed'
          : !complete ? 'unavailable' : oversized ? 'too-large' : 'ready',
      } as Entry
    })
}

export function inspectLegacyDocuments(actor: string, space: string) {
  access(actor, space, 'owner')
  return entries(space).map(({ document, status }) => ({
    document: document.id, title: document.title, revisions: document.head, status,
  }))
}

// The caller chooses when to run this after reviewing inspectLegacyDocuments.
// Existing Documents and revision bodies remain untouched for rollback.
export function migrateLegacyDocuments(actor: string, space: string) {
  return db.transaction(() => {
    access(actor, space, 'owner')
    const source = entries(space)
    const ready = source.filter((entry) => entry.status === 'ready')
    if (!ready.length) return { imported: 0, remaining: source.filter((entry) => entry.status !== 'imported').length }
    const notebook = notebookId(space)
    const existing = one('SELECT space FROM notebooks WHERE id=?', notebook)
    requireThat(!existing || existing.space === space, 'Imported notebook ID is in use', 409)
    if (!existing)
      run('INSERT INTO notebooks VALUES(?,?,?,?)', notebook, space, 'Imported documents', actor)
    for (const { document, revisions, fingerprint } of ready) {
      const page = pageId(document.id)
      requireThat(!one('SELECT 1 FROM notebook_pages WHERE id=?', page),
        'Imported page ID is in use', 409)
      run('INSERT INTO notebook_pages VALUES(?,?,NULL,?,?,?,?)',
        page, notebook, document.rowid, document.title, document.head, document.id)
      for (const revision of revisions) {
        const tree = legacyTree(revision.body!)
        requireThat(legacyText(tree) === revision.body, 'Imported text changed', 409)
        run('INSERT INTO notebook_revisions VALUES(?,?,?,?,?,?)',
          page, revision.version, document.title, JSON.stringify(tree), revision.actor,
          revision.at ?? Date.now())
        run('INSERT INTO notebook_fts(page,version,text) VALUES(?,?,?)',
          page, revision.version, revision.body)
        run('INSERT INTO notebook_migration_revisions VALUES(?,?,?,?,?)',
          document.id, revision.version, page, revision.version, hash(revision.body!))
      }
      run('INSERT INTO notebook_migrations VALUES(?,?,?,?,?,?)',
        document.id, space, page, document.head, fingerprint, Date.now())
    }
    return { imported: ready.length,
      remaining: source.length - ready.length - source.filter((entry) => entry.status === 'imported').length }
  }).immediate()
}
