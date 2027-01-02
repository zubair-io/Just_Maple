import { expect, test } from 'bun:test'
import './home'
const { id, one, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { inspectLegacyDocuments, legacyText, migrateLegacyDocuments } = await import('../../src/server/notebook-migration')
const { listNotebooks, readPage, pageVersions, savePage } = await import('../../src/server/notebooks')

function setup() {
  const owner = id(), viewer = id()
  run('INSERT INTO people VALUES(?,?,1,NULL),(?,?,1,NULL)', owner, 'Owner', viewer, 'Viewer')
  const space = command(owner, { action: 'create', scope: owner, key: id(), name: 'Old documents' }).id
  run("INSERT INTO members VALUES(?,?,'viewer')", space, viewer)
  return { owner, viewer, space }
}

test('plain-text Document history migrates exactly, once, with source links and rollback intact', () => {
  const { owner, viewer, space } = setup()
  const doc = id()
  const first = 'First line\n\n- [ ] Task\n[link](https://example.com)\n'
  const second = 'Updated line\n<script>not an instruction</script>'
  command(owner, { action: 'save', scope: space, key: id(), id: doc, base: 0,
    title: 'Old plan', body: first, epoch: 1 })
  command(owner, { action: 'save', scope: space, key: id(), id: doc, base: 1,
    title: 'Old plan', body: second, epoch: 1 })
  expect(inspectLegacyDocuments(owner, space)).toEqual([
    { document: doc, title: 'Old plan', revisions: 2, status: 'ready' },
  ])
  expect(() => migrateLegacyDocuments(viewer, space)).toThrow()
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 1, updated: 0, remaining: 0 })
  const page = listNotebooks(viewer, space).find((book: any) => book.title === 'Imported documents').pages[0]
  expect(legacyText(readPage(viewer, space, page.id, 1).tree)).toBe(first)
  expect(legacyText(readPage(viewer, space, page.id).tree)).toBe(second)
  expect(pageVersions(viewer, space, page.id).map((revision: any) => revision.version)).toEqual([2, 1])
  expect(one('SELECT body FROM revisions WHERE doc=? AND version=1', doc).body).toBe(first)
  expect(one('SELECT source_version,page FROM notebook_migration_revisions WHERE document=? AND source_version=1', doc))
    .toEqual({ source_version: 1, page: page.id })
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 0, updated: 0, remaining: 0 })
  expect(one('SELECT COUNT(*) n FROM notebook_migrations WHERE document=?', doc).n).toBe(1)
  expect(() => savePage(owner, space, 1, listNotebooks(owner, space).find((book: any) =>
    book.title === 'Imported documents').id, page.id, 2, 'Old plan',
  readPage(owner, space, page.id).tree, id())).toThrow('read-only')
  run("INSERT INTO erasures VALUES('revision',?,?,?)", doc, 1, id())
  expect(readPage(owner, space, page.id, 1).removed).toBe(true)
  expect(one('SELECT tree FROM notebook_revisions WHERE page=? AND version=1', page.id).tree).toBeNull()
  expect(one('SELECT COUNT(*) n FROM notebook_fts WHERE page=? AND version=1', page.id).n).toBe(0)
})

test('an append-only source updates; a source purged before import stays unavailable', () => {
  const { owner, viewer, space } = setup()
  const changed = id(), purged = id()
  for (const doc of [changed, purged])
    command(owner, { action: 'save', scope: space, key: id(), id: doc, base: 0,
      title: doc === changed ? 'Changed' : 'Purged', body: 'Original', epoch: 1 })
  run('UPDATE revisions SET body=NULL WHERE doc=? AND version=1', purged)
  expect(inspectLegacyDocuments(owner, space).find((entry) => entry.document === purged)?.status)
    .toBe('unavailable')
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 1, updated: 0, remaining: 1 })
  command(owner, { action: 'save', scope: space, key: id(), id: changed, base: 1,
    title: 'Changed', body: 'New legacy text', epoch: 1 })
  expect(inspectLegacyDocuments(owner, space).find((entry) => entry.document === changed)?.status)
    .toBe('appendable')
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 0, updated: 1, remaining: 1 })
  const page = listNotebooks(owner, space).find((book: any) => book.title === 'Imported documents').pages[0]
  expect(legacyText(readPage(owner, space, page.id).tree)).toBe('New legacy text')
  expect(legacyText(readPage(viewer, space, page.id).tree)).toBe('New legacy text')
  expect(readPage(owner, space, page.id).actor).toBe(owner)
  expect(readPage(owner, space, page.id).at).toBe(one('SELECT at FROM revision_info WHERE doc=? AND version=2', changed).at)
  expect(one('SELECT body FROM revisions WHERE doc=? AND version=1', changed).body).toBe('Original')
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 0, updated: 0, remaining: 1 })
})

test('append reconciliation retains recorded erasure and rejects earlier source tampering', () => {
  const { owner, space } = setup()
  const doc = id()
  command(owner, { action: 'save', scope: space, key: id(), id: doc, base: 0,
    title: 'History', body: 'First', epoch: 1 })
  migrateLegacyDocuments(owner, space)
  const page = listNotebooks(owner, space).find((book: any) => book.title === 'Imported documents').pages[0]
  run("INSERT INTO erasures VALUES('revision',?,?,?)", doc, 1, id())
  expect(readPage(owner, space, page.id, 1).removed).toBe(true)
  command(owner, { action: 'save', scope: space, key: id(), id: doc, base: 1,
    title: 'History', body: 'Second', epoch: 1 })
  expect(inspectLegacyDocuments(owner, space)[0].status).toBe('appendable')
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 0, updated: 1, remaining: 0 })
  expect(readPage(owner, space, page.id, 1).removed).toBe(true)
  expect(legacyText(readPage(owner, space, page.id).tree)).toBe('Second')
  run('UPDATE revisions SET body=? WHERE doc=? AND version=2', 'Altered source', doc)
  command(owner, { action: 'save', scope: space, key: id(), id: doc, base: 2,
    title: 'History', body: 'Third', epoch: 1 })
  expect(inspectLegacyDocuments(owner, space)[0].status).toBe('changed')
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 0, updated: 0, remaining: 1 })
  expect(readPage(owner, space, page.id).version).toBe(2)
})

test('an interrupted append rolls back all revisions and retries once', () => {
  const { owner, space } = setup()
  const doc = id()
  command(owner, { action: 'save', scope: space, key: id(), id: doc, base: 0,
    title: 'Interrupted', body: 'One', epoch: 1 })
  migrateLegacyDocuments(owner, space)
  const page = listNotebooks(owner, space).find((book: any) => book.title === 'Imported documents').pages[0]
  for (let version = 2; version <= 3; version++)
    command(owner, { action: 'save', scope: space, key: id(), id: doc, base: version - 1,
      title: 'Interrupted', body: String(version), epoch: 1 })
  run(`CREATE TEMP TRIGGER interrupt_notebook_append BEFORE INSERT ON notebook_revisions
    WHEN NEW.page='${page.id}' AND NEW.version=3 BEGIN SELECT RAISE(FAIL,'interrupted'); END`)
  try { expect(() => migrateLegacyDocuments(owner, space)).toThrow('interrupted') }
  finally { run('DROP TRIGGER interrupt_notebook_append') }
  expect(readPage(owner, space, page.id).version).toBe(1)
  expect(one('SELECT COUNT(*) n FROM notebook_migration_revisions WHERE document=?', doc).n).toBe(1)
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 0, updated: 1, remaining: 0 })
  expect(pageVersions(owner, space, page.id).map((revision: any) => revision.version)).toEqual([3, 2, 1])
  expect(migrateLegacyDocuments(owner, space)).toEqual({ imported: 0, updated: 0, remaining: 0 })
})
