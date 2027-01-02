import { expect, test } from 'bun:test'
import './home'
const { id, run, access, one } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { createNotebook, readPage, restorePage, savePage, searchPages } = await import('../../src/server/notebooks')
const { readNotebookImage, saveNotebookImage } = await import('../../src/server/notebook-assets')
const { notebookInput } = await import('../../src/server/notebook-input')
const { plan, apply } = await import('../../src/server/erasure')

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
const tree = (text: string, asset?: string) => ({ schema: 1, doc: { type: 'doc', content: [
  { type: 'paragraph', content: [{ type: 'text', text }] },
  ...(asset ? [{ type: 'image', attrs: { asset, alt: 'Sample' } }] : []),
] } })

function setup() {
  const owner = id(), editor = id(), viewer = id()
  for (const person of [owner, editor, viewer])
    run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const scope = (command(owner, { action: 'create', scope: owner, key: id(), name: 'Notebook purge' }) as any).id
  run("INSERT INTO members VALUES(?,?,'editor'),(?,?,'viewer')", scope, editor, scope, viewer)
  const book = createNotebook(owner, scope, 1, 'Pages', id())
  const page = savePage(editor, scope, 1, book.id, null, 0, 'Private title', tree('First version'), id())
  return { owner, editor, viewer, scope, book, page }
}

test('only the Owner can purge a native Notebook revision and its unreferenced image', () => {
  const { owner, editor, viewer, scope, book, page } = setup()
  const asset = saveNotebookImage(editor, scope, 1, page.id, 'image/png', png)
  savePage(editor, scope, 1, book.id, page.id, 1, 'Private title', tree('PURGEIMAGE981', asset.id), id())
  const input = { scope, epoch: 1, kind: 'notebook_revision', ref: page.id, version: 2 }
  expect(() => plan(editor, input)).toThrow('Only the Owner')
  expect(() => plan(viewer, input)).toThrow('Only the Owner')
  const preview = plan(owner, input)
  expect(preview.impact.media).toBe(1)
  apply(owner, input, preview.binding)
  expect(readPage(viewer, scope, page.id, 2).removed).toBe(true)
  expect(readPage(viewer, scope, page.id, 2).title).toBe('Content removed')
  expect(searchPages(viewer, scope, 'PURGEIMAGE981')).toEqual([])
  expect(() => notebookInput(viewer, scope, 2, { id: page.id, head: 2 }))
    .toThrow('Notebook page changed')
  expect(() => readNotebookImage(viewer, asset.id)).toThrow()
  expect(() => savePage(editor, scope, 2, book.id, page.id, 2, 'Revived', tree('Revived'), id()))
    .toThrow('Page content removed')
  expect(restorePage(owner, scope, 2, page.id, 1, 2, id()).version).toBe(3)
  expect(() => restorePage(owner, scope, 2, page.id, 2, 3, id())).toThrow('Revision unavailable')
})

test('purging one version retains media referenced by another; stale preview cannot erase a new edit', () => {
  const { owner, editor, viewer, scope, book, page } = setup()
  const asset = saveNotebookImage(editor, scope, 1, page.id, 'image/png', png)
  const draftBytes = Uint8Array.from([...png, 2])
  const draftImage = saveNotebookImage(editor, scope, 1, page.id, 'image/png', draftBytes)
  savePage(editor, scope, 1, book.id, page.id, 1, 'Photo', tree('One', asset.id), id())
  const selected = { scope, epoch: 1, kind: 'notebook_revision', ref: page.id, version: 2 }
  const stale = plan(owner, selected)
  savePage(editor, scope, 1, book.id, page.id, 2, 'Photo', tree('Two', asset.id), id())
  expect(() => apply(owner, selected, stale.binding)).toThrow('Impact changed')
  const fresh = plan(owner, selected)
  expect(fresh.impact.media).toBe(0)
  apply(owner, selected, fresh.binding)
  expect([...readNotebookImage(viewer, asset.id).bytes]).toEqual([...png])
  const last = { ...selected, epoch: access(owner, scope).epoch, version: 3 }
  const final = plan(owner, last)
  expect(final.impact.media).toBe(1)
  apply(owner, last, final.binding)
  expect(() => readNotebookImage(viewer, asset.id)).toThrow()
  expect([...readNotebookImage(viewer, draftImage.id).bytes]).toEqual([...draftBytes])
  expect(one('SELECT COUNT(*) n FROM notebook_assets WHERE page=?', page.id).n).toBe(1)
})

test('a Notebook purge cancels work holding the selected page revision', () => {
  const { owner, editor, scope, page } = setup()
  const job = (command(editor, { action: 'ask', scope, key: id(), text: 'Review this page',
    page: { id: page.id, head: 1 } }) as any).job
  const selected = { scope, epoch: 1, kind: 'notebook_revision', ref: page.id, version: 1 }
  const preview = plan(owner, selected)
  apply(owner, selected, preview.binding)
  expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('cancelled')
  expect(one('SELECT inputs FROM jobs WHERE id=?', job).inputs).toBe('{}')
  expect(() => plan(owner, { ...selected, epoch: 2 })).toThrow('Content no longer available')
})
