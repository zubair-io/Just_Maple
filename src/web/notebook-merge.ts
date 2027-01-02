type Node = { type: string; text?: string; content?: Node[]; attrs?: Record<string, unknown> }
type Document = { type: 'doc'; content: Node[] }

export function readablePage(doc: Document): string {
  const text = (node: Node): string => {
    if (node.type === 'text') return node.text ?? ''
    if (node.type === 'hardBreak') return '\n'
    return (node.content ?? []).map(text).join(node.type === 'doc' ? '\n' : '')
  }
  return text(doc)
}

export function combinePage(
  base: { title: string; doc: Document },
  draft: { title: string; doc: Document },
  latest: { title: string; doc: Document },
) {
  const changed = (a: Document, b: Document) => JSON.stringify(a) !== JSON.stringify(b)
  const draftChanged = changed(base.doc, draft.doc)
  const latestChanged = changed(base.doc, latest.doc)
  const titleConflict = draft.title !== base.title && latest.title !== base.title && draft.title !== latest.title
  const bodyConflict = draftChanged && latestChanged && changed(draft.doc, latest.doc)
  let doc = draftChanged ? draft.doc : latest.doc
  if (bodyConflict || titleConflict) {
    const heading = titleConflict ? `Your draft title: ${draft.title}` : 'Your draft · review before saving'
    doc = { type: 'doc', content: [
      ...latest.doc.content,
      { type: 'horizontalRule' },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: heading }] },
      ...(bodyConflict ? draft.doc.content : []),
    ] }
  }
  const title = draft.title === base.title || titleConflict ? latest.title : draft.title
  return { title, doc, needsReview: bodyConflict || titleConflict }
}
