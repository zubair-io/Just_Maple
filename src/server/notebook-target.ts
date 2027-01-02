import { one } from './store'

export const notebookTitle = 'Review findings'
export const pageTitle = 'Acceptance checklist'

export function notebookDestination(space: string) {
  const book = one('SELECT id FROM notebooks WHERE space=? AND title=? ORDER BY rowid LIMIT 1',
    space, notebookTitle)
  const page = book ? one(`SELECT id,head FROM notebook_pages WHERE notebook=? AND title=?
    AND source_document IS NULL ORDER BY position LIMIT 1`, book.id, pageTitle) : null
  return { book: book?.id as string | undefined, page: page?.id as string | undefined,
    head: (page?.head || 0) as number }
}
