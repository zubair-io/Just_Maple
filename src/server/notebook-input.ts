import { notebookHost } from './notebook-plugin'
import { pageText } from './notebooks'
import { requireThat, word } from './store'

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
