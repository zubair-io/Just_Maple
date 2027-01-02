import { notebookHost } from './notebook-plugin'
import { pageText } from './notebooks'
import { all, requireThat, word } from './store'

export type PageReference = { id: string; head: number }

export function notebookInput(actor: string, space: string, epoch: number, input: PageReference) {
  requireThat(input && typeof input === 'object' && Number.isSafeInteger(input.head) && input.head > 0,
    'Choose a saved Notebook page.', 400)
  const page = notebookHost.invoke(actor, space, epoch, 'notebooks', 'read',
    { page: word(input.id) }) as any
  requireThat(page.head === input.head && !page.removed,
    'Notebook page changed. Ask again using the latest revision.', 409)
  return { id: page.id, head: page.head, title: page.title, body: pageText(page.tree), kind: 'page' as const }
}

export function notebookReviewInputs(actor: string, space: string, epoch: number) {
  const available = new Set(all(`SELECT p.id FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
    JOIN notebook_revisions r ON r.page=p.id AND r.version=p.head
    WHERE n.space=? AND r.tree IS NOT NULL`, space).map((row) => row.id))
  if (!available.size) return []
  const books = notebookHost.invoke(actor, space, epoch, 'notebooks', 'list', {}) as
    { pages: PageReference[] }[]
  const pages = books.flatMap((book) => book.pages).filter((page) => available.has(page.id))
  requireThat(pages.length <= 16, 'Review one Notebook page at a time for this Space.', 409)
  return pages.map((page) => notebookInput(actor, space, epoch, page))
}
