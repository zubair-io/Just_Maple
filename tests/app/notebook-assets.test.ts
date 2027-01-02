import { expect, test } from 'bun:test'
import './home'
const { id, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { createNotebook, savePage, readPage } = await import('../../src/server/notebooks')
const { saveNotebookImage, readNotebookImage } = await import('../../src/server/notebook-assets')

const png = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
])

function setup() {
  const owner = id(), viewer = id(), outsider = id()
  for (const person of [owner, viewer, outsider])
    run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const space = command(owner, { action: 'create', scope: owner, key: id(), name: 'Image team' }).id
  run("INSERT INTO members VALUES(?,?,'viewer')", space, viewer)
  const book = createNotebook(owner, space, 1, 'Photos', id())
  const page = savePage(owner, space, 1, book.id, null, 0, 'Photo',
    { schema: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] } }, id())
  return { owner, viewer, outsider, space, book, page }
}

test('Notebook images belong to a page and current Space members only', () => {
  const { owner, viewer, outsider, space, book, page } = setup()
  const saved = saveNotebookImage(owner, space, 1, page.id, 'image/png', png)
  expect(saveNotebookImage(owner, space, 1, page.id, 'image/png', png)).toEqual(saved)
  const tree = { schema: 1, doc: { type: 'doc', content: [
    { type: 'image', attrs: { asset: saved.id, alt: 'One pixel' } },
  ] } }
  savePage(owner, space, 1, book.id, page.id, 1, 'Photo', tree, id())
  expect(readPage(viewer, space, page.id).tree.doc).toEqual(tree.doc)
  expect([...readNotebookImage(viewer, saved.id).bytes]).toEqual([...png])
  expect(() => readNotebookImage(outsider, saved.id)).toThrow()
  expect(() => saveNotebookImage(viewer, space, 1, page.id, 'image/png', png)).toThrow()
  run('DELETE FROM members WHERE space=? AND person=?', space, viewer)
  expect(() => readNotebookImage(viewer, saved.id)).toThrow()
})

test('Notebook rejects media from another page, forged image paths and stale grants', () => {
  const { owner, space, book, page } = setup()
  const second = savePage(owner, space, 1, book.id, null, 0, 'Second',
    { schema: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] } }, id())
  const asset = saveNotebookImage(owner, space, 1, page.id, 'image/png', png)
  const image = (key: string) => ({ schema: 1, doc: { type: 'doc', content: [
    { type: 'image', attrs: { asset: key, alt: '' } },
  ] } })
  expect(() => savePage(owner, space, 1, book.id, second.id, 1, 'Second', image(asset.id), id()))
    .toThrow('Image belongs to another page')
  expect(() => savePage(owner, space, 1, book.id, page.id, 1, 'Photo', image('https://example.com/a'), id()))
    .toThrow('Invalid page image')
  expect(() => saveNotebookImage(owner, space, 1, page.id, 'image/png', new Uint8Array([1, 2, 3])))
    .toThrow('Invalid image bytes')
  run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', space)
  expect(() => saveNotebookImage(owner, space, 1, page.id, 'image/png', png))
    .toThrow('Space changed')
})
