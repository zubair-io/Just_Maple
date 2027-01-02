import { expect, test } from 'bun:test'
import './home'
const { access, all, id, one, run } = await import('../../src/server/store')
const { command, snapshot } = await import('../../src/server/api')
const { createNotebook, readPage, savePage } = await import('../../src/server/notebooks')
const { notebookHost } = await import('../../src/server/notebook-plugin')
const { explainTransfer } = await import('../../src/server/transfer-proof')
const { notebookInput } = await import('../../src/server/notebook-input')
const { verifyFindings } = await import('../../src/server/work')

const owner = id(), editor = id()
for (const person of [owner, editor]) run('INSERT INTO people VALUES(?,?,1,?)', person, person, 'local')
const act = (person: string, scope: string, action: string, data: any = {}) =>
  command(person, { key: id(), scope, action, ...data }) as any
const source = act(owner, owner, 'create', { name: 'Source plans' }).id
const target = act(owner, owner, 'create', { name: 'Shared launch' }).id
run("INSERT INTO members VALUES(?,?,'editor')", target, editor)
act(owner, source, 'model', { model: 'script' })
const sourceEpoch = access(owner, source).epoch
const sourceBook = createNotebook(owner, source, sourceEpoch, 'Plans', id())
const tree = (text: string) => ({ schema: 1 as const, doc: { type: 'doc' as const,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } })
const sourcePage = savePage(owner, source, sourceEpoch, sourceBook.id, null, 0,
  'Launch', tree('Invite a second member and verify access'), id())

function prepared(item = 'Test removal of the invited member') {
  const head = one('SELECT head FROM notebook_pages WHERE id=?', sourcePage.id).head
  const job = act(owner, owner, 'ask', { text:
    'Review Notebook pages in Source plans. Put the findings into a Notebook page in Shared launch.' }).job
  const findings = verifyFindings({ findings: [
    { quote: 'second member', item },
    { quote: 'second member', item: 'Private unapproved test' },
  ] }, [notebookInput(owner, source, sourceEpoch, { id: sourcePage.id, head })])
  run("UPDATE jobs SET findings=?,state='waiting' WHERE id=?", JSON.stringify(findings), job)
  return job as string
}

test('an approved Notebook transfer creates only the selected page content and a checked receipt', () => {
  const job = prepared()
  expect(JSON.parse(one('SELECT inputs FROM jobs WHERE id=?', job).inputs).targetKind).toBe('page')
  expect(all('SELECT id FROM notebooks WHERE space=?', target)).toEqual([])
  expect(() => act(editor, editor, 'share', { id: job, generation: 1, anchors: [1] })).toThrow()
  expect(all('SELECT id FROM notebooks WHERE space=?', target)).toEqual([])
  const receipt = act(owner, owner, 'share', { id: job, generation: 1, anchors: [1] })
  expect(receipt.verifier).toBe('notebook-checklist-v1')
  const page = readPage(editor, target, receipt.doc)
  expect(pageText(page.tree)).toBe('Test removal of the invited member')
  expect(JSON.stringify(snapshot({ id: editor, active: 1 }))).not.toContain('second member')
  expect(JSON.stringify(snapshot({ id: editor, active: 1 }))).not.toContain('Private unapproved test')
  expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('verified')
  const message = one('SELECT message FROM transfer_messages WHERE doc=?', receipt.doc).message
  expect(explainTransfer(editor, 'messages', message)).toEqual({
    verified: true, requester: owner, savedBy: owner, version: 1, base: 0, count: 1,
  })
  expect(page.why).toEqual(explainTransfer(editor, 'messages', message))
  act(owner, owner, 'ask', { text: 'Where are we?' })
  const personal = snapshot({ id: owner, active: 1 }).sections.find((section: any) => section.id === owner)
  expect(personal.messages.at(-1).status.some((item: any) =>
    item.link?.kind === 'page' && item.link.doc === receipt.doc)).toBe(true)
  expect(() => act(owner, owner, 'share', { id: job, generation: 1, anchors: [1] })).toThrow()
})

test('an approved Notebook transfer appends to the latest version without replacing an editor edit', () => {
  const prior = one(`SELECT p.id,p.notebook,p.head FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
    WHERE n.space=? AND p.title='Acceptance checklist'`, target)
  const job = prepared('Check the second member can leave')
  savePage(editor, target, access(editor, target).epoch, prior.notebook, prior.id, prior.head,
    'Acceptance checklist', tree('Editor note stays'), id())
  const receipt = act(owner, owner, 'share', { id: job, generation: 1, anchors: [1] })
  expect(receipt.base).toBe(prior.head + 1)
  const page = readPage(editor, target, receipt.doc)
  expect(pageText(page.tree)).toContain('Editor note stays')
  expect(pageText(page.tree)).toContain('Check the second member can leave')
  expect(page.version).toBe(prior.head + 2)
})

test('a changed saved page fails independent verification and rolls back the approval', () => {
  const job = prepared('Check the persisted page')
  const before = one(`SELECT p.head FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
    WHERE n.space=? AND p.title='Acceptance checklist'`, target).head
  const corrupted = JSON.stringify(tree('Corrupted result')).replaceAll("'", "''")
  run(`CREATE TEMP TRIGGER corrupt_transfer AFTER INSERT ON notebook_revisions
    WHEN new.title='Acceptance checklist' BEGIN
      UPDATE notebook_revisions SET tree='${corrupted}'
      WHERE page=new.page AND version=new.version;
    END`)
  try {
    expect(() => act(owner, owner, 'share', { id: job, generation: 1, anchors: [1] }))
      .toThrow('Saved Notebook checklist failed verification')
    expect(one(`SELECT p.head FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
      WHERE n.space=? AND p.title='Acceptance checklist'`, target).head).toBe(before)
    expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('waiting')
  } finally { run('DROP TRIGGER corrupt_transfer') }
})

test('revoking the Notebook write grant before approval prevents the transfer', () => {
  const job = prepared('Check revoked write grant')
  const count = () => one(`SELECT COUNT(*) n FROM notebook_revisions r JOIN notebook_pages p ON p.id=r.page
    JOIN notebooks n ON n.id=p.notebook WHERE n.space=? AND r.title='Acceptance checklist'`, target).n
  const before = count()
  const epoch = access(owner, target).epoch
  notebookHost.setGrant(owner, target, epoch, 'notebooks', ['list', 'read'])
  expect(() => act(owner, owner, 'share', { id: job, generation: 1, anchors: [1] })).toThrow()
  expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('waiting')
  expect(count()).toBe(before)
})

test('an expired Notebook review renews against fresh pages and a correction keeps page context', () => {
  const commands = notebookHost.manifest('notebooks').commands.map((entry) => entry.name)
  notebookHost.setGrant(owner, target, access(owner, target).epoch, 'notebooks', commands)
  const job = prepared('Check updated source page')
  const prior = one('SELECT head FROM notebook_pages WHERE id=?', sourcePage.id).head
  savePage(owner, source, sourceEpoch, sourceBook.id, sourcePage.id, prior,
    'Launch', tree('Invite a second member and verify access with a fresh check'), id())
  run("UPDATE review_decisions SET state='expired' WHERE job=?", job)
  run("UPDATE jobs SET state='blocked',detail='Approval expired. Review again.' WHERE id=?", job)
  const renewed = act(owner, owner, 'renew', { id: job, generation: 1 })
  expect(renewed.generation).toBe(2)
  const current = JSON.parse(one('SELECT inputs FROM jobs WHERE id=?', job).inputs)
  expect(current.pages).toEqual([{ id: sourcePage.id, head: prior + 1 }])
  expect(current.targetKind).toBe('page')
  const corrected = prepared('Check changed destination')
  act(owner, owner, 'correct', { id: corrected, generation: 1, docs: [sourcePage.id],
    target: null })
  const revised = one('SELECT inputs,target,state FROM jobs WHERE id=?', corrected)
  expect(revised.target).toBeNull()
  expect(revised.state).toBe('queued')
  expect(JSON.parse(revised.inputs).pages).toEqual([{ id: sourcePage.id, head: prior + 1 }])
})

test('altering a saved Notebook revision invalidates its transfer explanation', () => {
  const job = one(`SELECT id,doc,receipt FROM jobs WHERE state='verified'
    AND json_extract(receipt,'$.verifier')='notebook-checklist-v1' ORDER BY rowid DESC LIMIT 1`)
  const receipt = JSON.parse(job.receipt)
  const message = one('SELECT message FROM transfer_messages WHERE doc=? AND version=?',
    job.doc, receipt.version).message
  run('UPDATE notebook_revisions SET tree=? WHERE page=? AND version=?',
    JSON.stringify(tree('Corrupted result')), job.doc, receipt.version)
  expect(explainTransfer(editor, 'messages', message)).toEqual({ verified: false })
  expect(readPage(editor, target, job.doc, receipt.version).why).toEqual({ verified: false })
})

function pageText(page: any) {
  const text: string[] = []
  const visit = (node: any) => {
    if (typeof node.text === 'string') text.push(node.text)
    for (const child of node.content || []) visit(child)
  }
  visit(page.doc)
  return text.join(' ')
}
