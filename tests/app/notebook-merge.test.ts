import { expect, test } from 'bun:test'
import { combinePage, readablePage } from '../../src/web/notebook-merge'

const doc = (text: string) => ({ type: 'doc' as const,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

test('unchanged draft adopts the other member’s edit', () => {
  const result = combinePage({ title: 'Page', doc: doc('Original') },
    { title: 'Page', doc: doc('Original') }, { title: 'Page', doc: doc('Alex edit') })
  expect(readablePage(result.doc)).toBe('Alex edit')
  expect(result.needsReview).toBe(false)
})

test('two edited bodies and titles remain visible after explicit combine', () => {
  const result = combinePage({ title: 'Page', doc: doc('Original') },
    { title: 'Writer title', doc: doc('Writer draft') },
    { title: 'Alex title', doc: doc('Alex edit') })
  const text = readablePage(result.doc)
  expect(result.title).toBe('Alex title')
  expect(text).toContain('Alex edit')
  expect(text).toContain('Writer draft')
  expect(text).toContain('Writer title')
  expect(result.needsReview).toBe(true)
})

test('a single editor change keeps structured marks without duplicating the base', () => {
  const marked = { type: 'doc' as const, content: [{ type: 'paragraph', content: [
    { type: 'text', text: 'Writer draft', marks: [{ type: 'bold' }] }] }] }
  const result = combinePage({ title: 'Page', doc: doc('Original') },
    { title: 'Page', doc: marked }, { title: 'Page', doc: doc('Original') })
  expect(result.doc).toEqual(marked)
  expect(result.needsReview).toBe(false)
})
