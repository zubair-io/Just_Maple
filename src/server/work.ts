import { requestNarrowing } from './narrow'
import { pendingDeadline } from './review-decisions'
import { readNow } from './reads'
import { listChanges, changeQuestion } from './changes'
import { requestStatus } from './status'
import { refs } from './space-choice'
import { parseRequest } from './requests'
import { notebookInput, notebookReviewInputs } from './notebook-input'
import { notebookHost } from './notebook-plugin'
import { applyNotebookTransfer } from './notebook-transfer'
import { notebookDestination } from './notebook-target'
import { recordApproval, prepareCheck } from './checklist'
import { reference, excerpt } from './memory'
import {
  access,
  all,
  append,
  documentHeads,
  event,
  hash,
  id,
  one,
  requireThat,
  run,
  save,
  word,
} from './store'

export const modelBase = 'http://127.0.0.1:11434/v1'
export async function catalog() {
  const r = await fetch(modelBase + '/models', { signal: AbortSignal.timeout(3000) })
  if (!r.ok) throw Error('Local model catalog unavailable')
  const data: any = await r.json()
  return data.data.map((m: any) => m.id).filter((s: any) => typeof s === 'string')
}
const now = () => Date.now()
export function valid(j: any) {
  const s = access(j.actor, j.source)
  requireThat(
    s && !s.archived && s.epoch === j.epoch && s.model === j.model,
    'Space or provider changed',
    409,
  )
  if (j.scope !== j.actor) access(j.actor, j.scope, 'editor')
  if (j.target) {
    const t = access(j.actor, j.target, 'editor')
    requireThat(t.epoch === j.targetEpoch && s.role === 'owner', 'Review sharing permissions again', 409)
  }
}
// Recheck a private reader on first delivery and on an idempotent retry.
// A returning member needs a fresh grant even when an old client omitted its epoch.
export function checkReader(actor: string, b: any) {
  if (!b.reader) return
  const source = access(actor, b.reader)
  requireThat(!source.archived)
  if (b.readerEpoch !== undefined || one('SELECT 1 FROM former_members WHERE space=? AND person=?', b.reader, actor))
    requireThat(source.epoch === b.readerEpoch, 'Reader permissions changed.', 409)
}

export function ask(actor: string, b: any) {
  const text = word(b.text, 262144),
    scope = b.scope || actor
  const here = access(actor, scope, 'editor')
  const personal = scope === actor
  if (b.person) requireThat(b.person === actor, 'Account changed. Check the message.', 409)
  if (!personal && b.epoch !== undefined)
    requireThat(here.epoch === b.epoch, 'Space changed. Check the audience before resending.', 409)
  checkReader(actor, b)
  if (personal && !b.reply && !b.page) {
    const proposal = requestNarrowing(actor, text, b.reader)
    if (proposal) return proposal
  }
  const plan = parseRequest(text)
  const clarify = (
    message = 'Which part should I work on? Please name one source Space and give the instruction directly.',
  ) => ({ message: append(actor, scope, text, null, message) })
  if (!b.reply && (!plan.visible || plan.ambiguous))
    return clarify('I haven’t started any work. What would you like me to do?')
  if (
    !b.reply &&
    plan.remember &&
    (plan.review || plan.transfer || plan.count || plan.question || plan.guarded)
  )
    return clarify()
  if (personal && !b.page && !b.reply && !b.reader && /^remember(?: that)?\s+/i.test(text) && !text.includes('\n')) {
    const value = word(text.replace(/^remember(?: that)?\s+/i, ''), 2000)
    const message = append(actor, scope, text, null, 'Saved to your private memory.')
    run('INSERT INTO notes VALUES(?,?,?,?,?,1)', id(), scope, actor, message, value)
    return { message }
  }
  if (!b.page && !b.reply && /^(where are we|status|what needs (me|my attention))[?.! ]*$/i.test(text)) {
    return requestStatus(actor, scope, text)
  }
  requireThat(!b.page || (!b.reply && !plan.transfer && !plan.count && !plan.remember),
    'Ask about one saved Notebook page at a time.', 400)
  const review = !b.reply && !!plan.review
  const count = !b.reply && !!plan.count
  const route = review || count ? [plan.count, plan.review].join(' ') : plan.visible
  const matches = personal && !b.reply ? refs(actor, route, 'source', b.bindings?.source, b.reader) : []
  if (!b.reply && (matches.length > 1 || (review && plan.question))) return clarify()
  const follow = b.reply ? reference(actor, scope, b.reply) : null
  if (b.reply) {
    excerpt(follow, text)
  }
  if (follow && b.reader) requireThat(b.reader === follow.source)
  const requestedSource = personal
    ? b.reader ||
      follow?.source ||
      ((review || count || b.bindings?.source || plan.visible.includes('@')) && matches[0]?.id) ||
      actor
    : scope
  const requested = access(actor, requestedSource)
  requireThat(!requested.archived)
  if (personal && !b.page && !b.reply && requestedSource !== actor && changeQuestion(text, requested.name))
    return listChanges(actor, requested, text)
  const read = count
    ? readNow(
        actor,
        requestedSource,
        plan.count,
        matches.find((m) => m.id === requestedSource)?.name || requested.name,
      )
    : null
  const counted = read?.answer || ''
  if (count && !read) return clarify('Name one Space and the exact records to count. No work has started.')
  if (read && !review && !plan.question && !plan.transfer) {
    const message = append(actor, scope, text, null, counted, requestedSource)
    read.record(message)
    return { message }
  }
  const independent = personal && !b.reader && !!counted && !review && !!plan.question
  const source = independent ? actor : requestedSource
  const s = access(actor, source)
  const destinations =
    personal && review && plan.transfer
      ? refs(actor, plan.transfer, 'target', b.bindings?.target, undefined, s).filter((m) => m.id !== source)
      : []
  if (review && plan.transfer && destinations.length !== 1)
    return clarify('Where should I put the findings? Name the source and one destination Space.')
  const target = destinations[0]?.id
  const dest = target ? access(actor, target, 'editor') : null
  if (target) requireThat(s.role === 'owner', 'Only the source Owner can share findings', 403)
  const notebookTarget = !!(target && review && /\bnotebook page\b/i.test(plan.transfer))
  if (notebookTarget) {
    notebookHost.authorize(actor, target!, dest!.epoch, 'notebooks', 'save')
    if (!notebookDestination(target!).book)
      notebookHost.authorize(actor, target!, dest!.epoch, 'notebooks', 'create')
  }
  const page = b.page ? notebookInput(actor, source, s.epoch, b.page) : null
  const wantsPages = review && /\bnotebooks?\b/i.test(plan.review)
  const pages = wantsPages && !page && source !== actor
    ? notebookReviewInputs(actor, source, s.epoch) : []
  if (wantsPages && !page) requireThat(pages.length > 0,
    'No saved Notebook pages in this Space to review.', 409)
  const docs = page || pages.length ? [] : documentHeads(source)
  if (review) requireThat(source !== actor && (page || pages.length || docs.length),
    'Choose a Space with Notebook pages or Documents to review.', 409)
  const key = id(),
    stamp = now()
  const checklist = target && !notebookTarget
    ? one(
        "SELECT * FROM documents WHERE space=? AND title='Acceptance checklist' ORDER BY rowid LIMIT 1",
        target,
      )
    : null
  const pageTarget = notebookTarget ? notebookDestination(target!) : null
  const inputs = docs.map((d) => ({ id: d.id, head: d.head }))
  const state = s.model ? 'queued' : 'blocked'
  const detail = s.model
    ? (!independent && counted) || 'Queued'
    : 'Connect a local model in this Space, then retry.'
  const prompt = review
    ? plan.review
    : counted && plan.question
      ? plan.question
      : plan.visible || 'Explain the provided quotation.'
  const quoted = !review && plan.quoted && source === scope ? plan.quoted : undefined
  run(
    `INSERT INTO jobs(id,actor,scope,source,target,kind,prompt,state,generation,created,updated,detail,model,epoch,targetEpoch,base,doc,inputs)
    VALUES(?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?)`,
    key,
    actor,
    scope,
    source,
    target || null,
    review ? 'review' : 'answer',
    prompt,
    state,
    stamp,
    stamp,
    detail,
    s.model,
    s.epoch,
    dest?.epoch ?? null,
    checklist?.head || pageTarget?.head || 0,
    checklist?.id || pageTarget?.page || id(),
    JSON.stringify({ docs: inputs, page: page ? { id: page.id, head: page.head } : undefined,
      pages: pages.length ? pages.map(({ id, head }) => ({ id, head })) : undefined,
      targetKind: notebookTarget ? 'page' : undefined,
      limited: !!page || pages.length > 0, reply: follow?.id, clauses: plan.clauses, quoted }),
  )
  const message = append(
    actor,
    scope,
    text,
    key,
    counted || null,
    requestedSource === actor ? null : requestedSource,
  )
  read?.record(message)
  return { job: key }
}

export function stop(actor: string, b: any) {
  const j = one(
    'SELECT * FROM jobs WHERE id=? AND actor=? AND scope=? AND generation=?',
    word(b.id),
    actor,
    b.scope,
    b.generation ?? null,
  )
  requireThat(
    j && !j.receipt && ['queued', 'running', 'waiting', 'blocked', 'conflict'].includes(j.state),
    'Request changed or already finished. Check its latest status.',
    409,
  )
  const detail = j.selected
    ? 'Stopped. The approved items were already shared. No checklist revision was saved.'
    : 'Stopped'
  run(
    "UPDATE jobs SET state='cancelled',generation=generation+1,detail=?,updated=? WHERE id=?",
    detail,
    now(),
    j.id,
  )
  // Fence the generation immediately. Claimed device work then fails its
  // signed status check, while the bounded call settles before releasing its slot.
  event(actor, j.scope, 'cancelled')
}
export function verifyFindings(data: any, docs: any[]) {
  requireThat(
    Array.isArray(data?.findings) && data.findings.length > 0 && data.findings.length <= 16,
    'No checkable findings',
    409,
  )
  const seen = new Set<string>()
  const checked = data.findings.map((f: any, i: number) => {
    const quote = word(f.quote, 1000),
      item = word(f.item, 1000)
    requireThat(!/[\r\n]/.test(item), 'A finding must be one item', 409)
    const d = docs.find((d) => d.body.includes(quote))
    requireThat(d && !seen.has(item), 'Missing exact quote or duplicate finding', 409)
    seen.add(item)
    const start = Buffer.byteLength(d.body.slice(0, d.body.indexOf(quote)))
    const end = start + Buffer.byteLength(quote)
    requireThat(Buffer.from(d.body).subarray(start, end).equals(Buffer.from(quote)))
    return { anchor: i + 1, item, quote, document: d.id, revision: d.head, start, end, digest: hash(d.body) }
  })
  requireThat(
    docs.every((d) => checked.some((f: any) => f.document === d.id)),
    'Missing document coverage',
    409,
  )
  return checked
}
export const controllers = new Map<string, AbortController>()
export function loadInputs(j: any) {
  const data = JSON.parse(j.inputs)
  if (data.reply) return []
  if (data.page) return [notebookInput(j.actor, j.source, j.epoch, data.page)]
  if (data.pages) {
    const current = notebookReviewInputs(j.actor, j.source, j.epoch)
    requireThat(current.length === data.pages.length && current.every((page, index) =>
      page.id === data.pages[index].id && page.head === data.pages[index].head),
    'Notebook pages changed. Start a new review.', 409)
    return current
  }
  const heads = documentHeads(j.source).filter(
    (d) => !data.limited || data.docs.some((a: any) => a.id === d.id),
  )
  requireThat(
    heads.length === data.docs.length &&
      heads.every((d) => data.docs.some((a: any) => a.id === d.id && a.head === d.head)),
    'Documents changed. Start a new review.',
    409,
  )
  return heads
}
export function decline(actor: string, b: any) {
  const j = one(
    "SELECT * FROM jobs WHERE id=? AND actor=? AND scope=? AND state='waiting' AND generation=?",
    b.id,
    actor,
    b.scope,
    b.generation,
  )
  requireThat(
    j?.target && j.findings && !j.selected,
    'Decision expired or already used',
    409,
  )
  valid(j)
  pendingDeadline(j)
  run(
    `UPDATE jobs SET state='partial',target=NULL,targetEpoch=NULL,doc=NULL,base=NULL,updated=?,
 detail='Review kept private. No items shared.' WHERE id=?`,
    now(),
    j.id,
  )
  event(actor, j.scope, 'declined')
  return { state: 'partial' }
}
export function share(actor: string, b: any) {
  const j = one('SELECT * FROM jobs WHERE actor=? AND id=?', actor, b.id)
  requireThat(
    j?.state === 'waiting' &&
      j.scope === b.scope &&
      j.generation === b.generation &&
      j.target,
    'Approval expired or already used',
    409,
  )
  valid(j)
  pendingDeadline(j)
  loadInputs(j)
  requireThat(Array.isArray(b.anchors), 'Choose findings', 400)
  const selected = JSON.parse(j.findings)
    .filter((f: any) => b.anchors.includes(f.anchor))
    .map((f: any) => ({ anchor: id(), item: f.item }))
  requireThat(selected.length && selected.length === b.anchors.length, 'Choose findings', 400)
  recordApproval(j, b.anchors, selected)
  run(
    "UPDATE jobs SET selected=?,state='disclosed',detail='Shared selected items',updated=? WHERE id=?",
    JSON.stringify(selected),
    now(),
    j.id,
  )
  event(actor, j.target, 'disclosed')
  if (JSON.parse(j.inputs).targetKind === 'page')
    return applyNotebookTransfer(actor, one('SELECT * FROM jobs WHERE id=?', j.id))
  return applyPatch(actor, { id: j.id, base: j.base }, true)
}
export function applyPatch(actor: string, b: any, first = false) {
  const j = first
    ? one('SELECT * FROM jobs WHERE id=?', b.id)
    : one(
        'SELECT j.* FROM shared_edits e JOIN jobs j ON e.job=j.id WHERE e.handle=? AND j.target=?',
        word(b.id),
        word(b.scope),
      )
  requireThat(j && j.state === (first ? 'disclosed' : 'conflict'))
  valid(j)
  access(actor, j.target, 'editor')
  const current = one('SELECT * FROM documents WHERE id=? AND space=?', j.doc, j.target)
  const base = current?.head || 0
  if (base !== b.base) {
    run("UPDATE jobs SET state='conflict',detail='Resolve edit',updated=? WHERE id=?", now(), j.id)
    return { conflict: true }
  }
  const verify = prepareCheck(actor, j.id, base)
  const previous = one('SELECT body FROM revisions WHERE doc=? AND version=?', j.doc, base)?.body || ''
  const items = JSON.parse(j.selected)
  const patch = items.map((f: any) => '- [ ] ' + f.item).join('\n')
  const body = (previous ? previous + '\n\n' : '') + patch
  const version = save(actor, j.target, j.doc, base, 'Acceptance checklist', body, j.id)
  const receipt = verify()
  const detail = items.length + ' of ' + items.length + ' approved items saved · revision ' + version
  run(
    "UPDATE jobs SET state='verified',receipt=?,detail=?,updated=? WHERE id=?",
    JSON.stringify(receipt),
    detail,
    now(),
    j.id,
  )
  const message = append(j.actor, j.target, 'Acceptance checklist', null, detail)
  run('INSERT INTO transfer_messages VALUES(?,?,?)', message, j.doc, version)
  if (first) return receipt
  return {
    verifier: receipt.verifier,
    version: receipt.version,
    count: receipt.count,
    doc: receipt.doc,
    base: receipt.base,
  }
}
