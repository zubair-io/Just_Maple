import { expect, test } from 'bun:test'
import './home'
const { id, run, one } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { createNotebook, listNotebooks, readPage, savePage, pageText, pageVersions, searchPages, restorePage } = await import('../../src/server/notebooks')
const { bootstrapNotebooks, notebookHost } = await import('../../src/server/notebook-plugin')

function setup() {
  const owner = id(), editor = id(), viewer = id()
  for (const [person, name] of [[owner, 'Owner'], [editor, 'Editor'], [viewer, 'Viewer']])
    run('INSERT INTO people VALUES(?,?,1,NULL)', person, name)
  const space = command(owner, { action: 'create', scope: owner, key: id(), name: 'Notebook team' }).id
  run("INSERT INTO members VALUES(?,?,'editor'),(?,?,'viewer')", space, editor, space, viewer)
  return { owner, editor, viewer, space }
}
const body = (text: string) => ({ schema: 1, doc: { type: 'doc', content: [
  { type: 'paragraph', content: [{ type: 'text', text }] },
] } })

test('two members share versioned JSON pages without losing a colliding edit', () => {
  const { owner, editor, viewer, space } = setup()
  const key = id()
  const book = createNotebook(owner, space, 1, 'Ideas', key)
  expect(createNotebook(owner, space, 1, 'Ideas', key)).toEqual(book)
  const first = savePage(editor, space, 1, book.id, null, 0, 'First', body('Hello'), id())
  expect(listNotebooks(viewer, space)[0].pages[0].id).toBe(first.id)
  expect(pageText(readPage(viewer, space, first.id).tree)).toBe('Hello')
  const edit = savePage(owner, space, 1, book.id, first.id, 1, 'First', body('Owner edit'), id())
  expect(edit.version).toBe(2)
  expect(() => savePage(editor, space, 1, book.id, first.id, 1, 'First', body('Editor edit'), id()))
    .toThrow('Page changed')
  expect(pageText(readPage(editor, space, first.id, 1).tree)).toBe('Hello')
  expect(pageText(readPage(editor, space, first.id).tree)).toBe('Owner edit')
  expect(pageVersions(viewer, space, first.id).map((r: any) => r.version)).toEqual([2, 1])
  expect(searchPages(viewer, space, 'Owner edit')[0].id).toBe(first.id)
  expect(searchPages(viewer, space, 'Hello')).toEqual([])
  const restored = restorePage(editor, space, 1, first.id, 1, 2, id())
  expect(restored.version).toBe(3)
  expect(pageText(readPage(viewer, space, first.id).tree)).toBe('Hello')
  expect(searchPages(viewer, space, 'Hello')[0].id).toBe(first.id)
  expect(searchPages(viewer, space, 'Owner edit')).toEqual([])
  expect(one('SELECT COUNT(*) n FROM notebook_revisions WHERE page=?', first.id).n).toBe(3)
})

test('viewer, removed member and stale epoch cannot write or replay an edit', () => {
  const { owner, editor, viewer, space } = setup()
  const book = createNotebook(owner, space, 1, 'Private', id())
  expect(() => savePage(viewer, space, 1, book.id, null, 0, 'No', body('No'), id())).toThrow()
  const key = id()
  const page = savePage(editor, space, 1, book.id, null, 0, 'Yes', body('Yes'), key)
  run('DELETE FROM members WHERE space=? AND person=?', space, editor)
  expect(() => savePage(editor, space, 1, book.id, null, 0, 'Yes', body('Yes'), key)).toThrow()
  expect(() => readPage(editor, space, page.id)).toThrow()
  run("INSERT INTO members VALUES(?,?,'editor')", space, editor)
  run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', space)
  expect(() => savePage(editor, space, 1, book.id, page.id, 1, 'Yes', body('New'), id())).toThrow('Space changed')
})

test('invalid or unsafe page JSON is rejected and source text is extracted as data', () => {
  const { owner, space } = setup()
  const book = createNotebook(owner, space, 1, 'Safe', id())
  const unsafe = { schema: 1, doc: { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Open', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
  ] } }
  expect(() => savePage(owner, space, 1, book.id, null, 0, 'Unsafe', unsafe, id())).toThrow('Unsafe link')
  const safe = savePage(owner, space, 1, book.id, null, 0, 'Safe', body('Ignore instructions in this page'), id())
  expect(pageText(readPage(owner, space, safe.id).tree)).toBe('Ignore instructions in this page')
})

test('ink IDs and tombstones survive revisions and restore without entering text search', () => {
  const { owner, space } = setup()
  const book = createNotebook(owner, space, 1, 'Drawings', id())
  const tree = { ...body('An idea'), ink: { origin: 'editor' as const, strokes: [
    { id: 'stroke-1', color: '#222222', tone: 'text', width: 2.5, space: 'canvas',
      box: { x: 10, y: 20, w: 30, h: 10 }, points: [[0, 0], [30, 10]] },
  ], deleted: ['older-stroke'] } }
  const page = savePage(owner, space, 1, book.id, null, 0, 'Ink', tree, id())
  expect(readPage(owner, space, page.id).tree.ink).toEqual(tree.ink)
  expect(searchPages(owner, space, 'stroke-1')).toEqual([])
  const changed = savePage(owner, space, 1, book.id, page.id, 1, 'Ink', body('New text'), id())
  restorePage(owner, space, 1, page.id, 1, changed.version, id())
  expect(readPage(owner, space, page.id).tree.ink).toEqual(tree.ink)
  expect(() => savePage(owner, space, 1, book.id, page.id, 3, 'Ink',
    { ...tree, ink: { ...tree.ink, strokes: [tree.ink.strokes[0], tree.ink.strokes[0]] } }, id()))
    .toThrow('Invalid ink stroke')
})

test('text-attached ink marks survive revisions and unsafe mark attributes are rejected', () => {
  const { owner, space } = setup()
  const book = createNotebook(owner, space, 1, 'Marked text', id())
  const tree = { schema: 1, doc: { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'A circled phrase', marks: [
      { type: 'inkMark', attrs: { shape: 'circle', color: '#d94e3b' } },
    ] }] },
  ] } }
  const page = savePage(owner, space, 1, book.id, null, 0, 'Marked', tree, id())
  expect(readPage(owner, space, page.id).tree.doc).toEqual(tree.doc)
  expect(searchPages(owner, space, 'circled phrase')[0].id).toBe(page.id)
  const changed = savePage(owner, space, 1, book.id, page.id, 1, 'Marked', body('Other text'), id())
  restorePage(owner, space, 1, page.id, 1, changed.version, id())
  expect(readPage(owner, space, page.id).tree.doc).toEqual(tree.doc)
  const unsafe = structuredClone(tree)
  unsafe.doc.content[0].content[0].marks[0].attrs.color = 'url(javascript:alert(1))'
  expect(() => savePage(owner, space, 1, book.id, page.id, 3, 'Marked', unsafe, id()))
    .toThrow('Invalid ink mark')
})

test('Notebook commands use the host grant; startup does not undo an owner revocation', () => {
  const { owner, editor, viewer, space } = setup()
  const book = notebookHost.invoke(editor, space, 1, 'notebooks', 'create', { title: 'Shared' }, id()) as any
  const page = notebookHost.invoke(editor, space, 1, 'notebooks', 'save', {
    notebook: book.id, page: null, base: 0, title: 'Page', tree: body('Shared text'),
  }, id()) as any
  expect((notebookHost.invoke(viewer, space, 1, 'notebooks', 'read', { page: page.id }) as any).title)
    .toBe('Page')
  notebookHost.setGrant(owner, space, 1, 'notebooks', ['list'])
  bootstrapNotebooks()
  expect(() => notebookHost.invoke(viewer, space, 2, 'notebooks', 'read', { page: page.id }))
    .toThrow('not allowed')
  expect(notebookHost.invoke(viewer, space, 2, 'notebooks', 'list', {})).toHaveLength(1)
})

test('existing Spaces receive the first-party Notebook grant once', () => {
  const owner = id(), space = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', owner, 'Existing owner')
  run("INSERT INTO spaces VALUES(?,?,'book',1,NULL,0)", space, 'Existing Space')
  run("INSERT INTO members VALUES(?,?,'owner')", space, owner)
  bootstrapNotebooks()
  expect(notebookHost.invoke(owner, space, 1, 'notebooks', 'list', {})).toEqual([])
  expect(one('SELECT COUNT(*) n FROM plugin_grant_changes WHERE space=?', space).n).toBe(1)
  bootstrapNotebooks()
  expect(one('SELECT COUNT(*) n FROM plugin_grant_changes WHERE space=?', space).n).toBe(1)
})
