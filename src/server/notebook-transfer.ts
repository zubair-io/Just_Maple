import { approvedSelection } from './checklist'
import { notebookHost } from './notebook-plugin'
import { readPage, type PageTree } from './notebooks'
import { notebookDestination, notebookTitle, pageTitle } from './notebook-target'
import { access, append, hash, one, requireThat, run } from './store'

function listItem(item: string) {
  return { type: 'listItem', content: [
    { type: 'paragraph', content: [{ type: 'text', text: item }] },
  ] }
}

export function applyNotebookTransfer(actor: string, j: any) {
  const target = access(actor, j.target, 'editor')
  const expected = approvedSelection(j)
  const selected = JSON.parse(j.selected) as { item: string }[]
  notebookHost.authorize(actor, j.target, target.epoch, 'notebooks', 'save')
  const before = notebookDestination(j.target)
  requireThat(!j.base || before.page === j.doc,
    'Destination page changed. Start a new review.', 409)
  if (!before.book) notebookHost.authorize(actor, j.target, target.epoch, 'notebooks', 'create')
  const book = before.book || (notebookHost.invoke(actor, j.target, target.epoch,
    'notebooks', 'create', { title: notebookTitle }, j.id + ':book') as any).id
  const previous = before.page ? readPage(actor, j.target, before.page) : null
  requireThat(!previous?.removed, 'Destination page content was removed.', 409)
  const base = previous?.head || 0
  const tree: PageTree = previous ? JSON.parse(JSON.stringify(previous.tree)) :
    { schema: 1, doc: { type: 'doc', content: [] } }
  const oldContent = JSON.stringify(tree.doc.content)
  const oldInk = JSON.stringify(tree.ink ?? null)
  const added = { type: 'bulletList', content: selected.map((entry) => listItem(entry.item)) }
  tree.doc.content.push(added)
  const operation = j.id + ':page'
  const saved = notebookHost.invoke(actor, j.target, target.epoch, 'notebooks', 'save',
    { notebook: book, page: before.page || null, base, title: pageTitle, tree }, operation) as any
  const head = readPage(actor, j.target, saved.id)
  const persisted = one('SELECT result FROM notebook_operations WHERE id=?', operation)
  const content = head.tree.doc.content
  requireThat(head.notebook === book && head.head === base + 1 && head.version === base + 1 &&
    head.actor === actor && head.title === pageTitle &&
    JSON.stringify(content.slice(0, -1)) === oldContent &&
    JSON.stringify(head.tree.ink ?? null) === oldInk &&
    JSON.stringify(content.at(-1)) === JSON.stringify(added) &&
    added.content.length === expected.length &&
    added.content.every((node, i) => hash(node.content[0].content[0].text) === expected[i].digest) &&
    persisted && JSON.parse(persisted.result).id === saved.id &&
    JSON.parse(persisted.result).version === saved.version,
  'Saved Notebook checklist failed verification', 409)
  const receipt = { verifier: 'notebook-checklist-v1', at: Date.now(),
    doc: saved.id, version: saved.version, base, actor, requester: j.actor,
    count: expected.length, digest: hash(JSON.stringify(head.tree)) }
  run('INSERT INTO checklist_checks VALUES(?,?,?)', j.id, j.generation, JSON.stringify(receipt))
  const detail = expected.length + ' of ' + expected.length + ' approved items saved · revision ' + saved.version
  run("UPDATE jobs SET doc=?,base=?,state='verified',receipt=?,detail=?,updated=? WHERE id=?",
    saved.id, base, JSON.stringify(receipt), detail, Date.now(), j.id)
  const message = append(j.actor, j.target, pageTitle, null, detail)
  run('INSERT INTO transfer_messages VALUES(?,?,?)', message, saved.id, saved.version)
  return receipt
}
