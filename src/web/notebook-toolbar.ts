import type { Editor } from '@tiptap/core'
import type { InkTool } from './notebook-ink'

export const textStyles = [{ id: 'paragraph', label: 'Text' }, { id: 'h1', label: 'Heading 1' },
  { id: 'h2', label: 'Heading 2' }, { id: 'h3', label: 'Heading 3' },
  { id: 'quote', label: 'Quote' }, { id: 'code', label: 'Code block' },
  { id: 'numbered', label: 'Numbered list' }]

export function currentStyle(editor?: Editor) {
  if (!editor) return 'paragraph'
  for (const level of [1, 2, 3]) if (editor.isActive('heading', { level })) return `h${level}`
  if (editor.isActive('blockquote')) return 'quote'
  if (editor.isActive('codeBlock')) return 'code'
  if (editor.isActive('orderedList')) return 'numbered'
  return 'paragraph'
}

export function styleLabel(style: string) {
  return ({ paragraph: 'Text', h1: 'H1', h2: 'H2', h3: 'H3',
    quote: 'Quote', code: 'Code', numbered: '1.' } as Record<string, string>)[style]
}

export function cycleStyleMenuKey(menu: HTMLElement | undefined, event: KeyboardEvent) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const options = Array.from(menu?.querySelectorAll('button') ?? [])
  const current = options.indexOf(document.activeElement as HTMLButtonElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
    (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
  event.preventDefault()
  options[next]?.focus()
}

export function revealInkTool(tools: HTMLElement | undefined, tool: Exclude<InkTool, null>) {
  const selected = tools?.querySelector<HTMLElement>(`[data-ink-tool="${tool}"]`)
  if (!tools || !selected) return
  const frame = tools.getBoundingClientRect(), button = selected.getBoundingClientRect()
  if (button.right > frame.right) tools.scrollLeft += button.right - frame.right + 4
  else if (button.left < frame.left) tools.scrollLeft -= frame.left - button.left + 4
}
