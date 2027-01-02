import { expect, test } from 'bun:test'
import './home'
const { access, append, id, run, one } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { execute } = await import('../../src/server/inference')
const { createNotebook, savePage } = await import('../../src/server/notebooks')
const { notebookHost } = await import('../../src/server/notebook-plugin')

const owner = id(), member = id(), outsider = id()
for (const person of [owner, member, outsider])
  run('INSERT INTO people VALUES(?,?,1,?)', person, person, 'personal')
const act = (person: string, scope: string, action: string, args: any = {}) =>
  command(person, { key: id(), scope, action, ...args }) as any
const space = act(owner, owner, 'create', { name: 'Shared writing' }).id
act(owner, space, 'model', { model: 'script' })
run("INSERT INTO members VALUES(?,?,'editor')", space, member)
const epoch = access(owner, space).epoch
const book = createNotebook(owner, space, epoch, 'Plans', id())
const tree = (text: string) => ({ schema: 1 as const, doc: { type: 'doc' as const, content: [
  { type: 'paragraph', content: [{ type: 'text', text }] },
] } })
const saved = savePage(owner, space, epoch, book.id, null, 0, 'Release plan', tree('Ship a two person pilot'), id())
savePage(owner, space, epoch, book.id, null, 0, 'Unrelated', tree('Confidential sibling'), id())
act(owner, space, 'save', { base: 0, title: 'Legacy secret', body: 'Confidential legacy document' })
const page = { id: saved.id, head: saved.version }
const ask = (person: string, scope: string, args: any = {}) =>
  act(person, scope, 'ask', { text: 'What does this Notebook page say?', page, ...args }).job

test('a named Notebook page is the only resource sent to the model', async () => {
  append(owner, space, 'Confidential previous conversation')
  run('INSERT INTO notes VALUES(?,?,?,?,?,1)', id(), space, owner, null, 'Confidential decision')
  const job = ask(member, space)
  const old = globalThis.fetch
  let payload: any
  globalThis.fetch = (async (_url: any, init: any) => {
    payload = JSON.parse(init.body)
    return Response.json({ choices: [{ message: { content: 'The pilot needs a release check.' } }],
      usage: { prompt_tokens: 25, completion_tokens: 10 } })
  }) as any
  try { await execute(job, 1) } finally { globalThis.fetch = old }
  const context = JSON.parse(payload.messages[1].content)
  expect(context.documents).toEqual([{ title: 'Release plan', body: 'Ship a two person pilot', head: 1 }])
  expect(JSON.stringify(context)).not.toContain('Confidential sibling')
  expect(JSON.stringify(context)).not.toContain('Confidential legacy document')
  expect(JSON.stringify(context)).not.toContain('Confidential previous conversation')
  expect(JSON.stringify(context)).not.toContain('Confidential decision')
  expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('ready')
  const sources = JSON.parse(one('SELECT usage FROM jobs WHERE id=?', job).usage).sources
  expect(sources.some((source: any) => source.kind === 'page' && source.id === page.id)).toBe(true)
})

test('reviewing one Notebook page verifies exact quotes against its pinned revision', async () => {
  const created = savePage(owner, space, epoch, book.id, null, 0, 'Launch checks',
    tree('Check the invited member can read the page'), id())
  const current = { id: created.id, head: created.version }
  const job = ask(owner, space, { page: current, text: 'Review this Notebook page.' })
  expect(one('SELECT kind FROM jobs WHERE id=?', job).kind).toBe('review')
  const old = globalThis.fetch
  let payload: any
  globalThis.fetch = (async (_url: any, init: any) => {
    payload = JSON.parse(init.body)
    return Response.json({ choices: [{ message: { content: JSON.stringify({ findings: [{
      quote: 'invited member can read the page',
      item: 'Test that a removed member can no longer read this page',
    }] }) } }], usage: { prompt_tokens: 25, completion_tokens: 20 } })
  }) as any
  try { await execute(job, 1) } finally { globalThis.fetch = old }
  const result = one('SELECT state,findings,usage FROM jobs WHERE id=?', job)
  expect(result.state).toBe('ready')
  expect(JSON.parse(result.findings)[0]).toMatchObject({ document: current.id,
    revision: current.head, quote: 'invited member can read the page' })
  expect(JSON.parse(result.usage).sources).toContainEqual({ kind: 'page',
    id: current.id, version: current.head })
  const context = JSON.parse(payload.messages[1].content)
  expect(context.documents).toEqual([{ title: 'Launch checks',
    body: 'Check the invited member can read the page', head: 1 }])
  expect(context.history).toEqual([])
  expect(context.notes).toEqual([])
})

test('an explicit Space Notebook review uses saved pages instead of legacy Documents', async () => {
  const writing = act(owner, owner, 'create', { name: 'Notebook review source' }).id
  act(owner, writing, 'model', { model: 'script' })
  const writingEpoch = access(owner, writing).epoch
  const notes = createNotebook(owner, writing, writingEpoch, 'Requirements', id())
  const savedPage = savePage(owner, writing, writingEpoch, notes.id, null, 0,
    'Pilot', tree('Invite a second writer to the shared page'), id())
  act(owner, writing, 'save', { base: 0, title: 'Old document', body: 'Legacy private draft' })
  const job = act(owner, writing, 'ask', { text: 'Review Notebook pages in this Space.' }).job
  const inputs = JSON.parse(one('SELECT inputs FROM jobs WHERE id=?', job).inputs)
  expect(inputs.pages).toEqual([{ id: savedPage.id, head: 1 }])
  expect(inputs.docs).toEqual([])
  const old = globalThis.fetch
  let payload: any
  globalThis.fetch = (async (_url: any, init: any) => {
    payload = JSON.parse(init.body)
    return Response.json({ choices: [{ message: { content: JSON.stringify({ findings: [{
      quote: 'second writer', item: 'Verify a removed writer cannot open the page',
    }] }) } }], usage: { prompt_tokens: 20, completion_tokens: 10 } })
  }) as any
  try { await execute(job, 1) } finally { globalThis.fetch = old }
  const context = JSON.parse(payload.messages[1].content)
  expect(context.documents).toEqual([{ title: 'Pilot',
    body: 'Invite a second writer to the shared page', head: 1 }])
  expect(JSON.stringify(context)).not.toContain('Legacy private draft')
  expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('ready')
})

test('a queued Space review stops before inference after a Notebook edit or grant revocation', async () => {
  const writing = act(owner, owner, 'create', { name: 'Changing notebook review' }).id
  act(owner, writing, 'model', { model: 'script' })
  const writingEpoch = access(owner, writing).epoch
  const notes = createNotebook(owner, writing, writingEpoch, 'Requirements', id())
  const page = savePage(owner, writing, writingEpoch, notes.id, null, 0,
    'Pilot', tree('First shared requirement'), id())
  const changed = act(owner, writing, 'ask', { text: 'Review Notebook pages.' }).job
  savePage(owner, writing, writingEpoch, notes.id, page.id, 1,
    'Pilot', tree('Revised shared requirement'), id())
  const old = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => { calls++; throw Error('Unexpected model call') }) as any
  try {
    await execute(changed, 1)
    expect(one('SELECT state FROM jobs WHERE id=?', changed).state).toBe('blocked')
    const revoked = act(owner, writing, 'ask', { text: 'Review Notebook pages.' }).job
    notebookHost.setGrant(owner, writing, writingEpoch, 'notebooks', ['list'])
    await execute(revoked, 1)
    expect(one('SELECT state FROM jobs WHERE id=?', revoked).state).toBe('blocked')
    expect(calls).toBe(0)
  } finally { globalThis.fetch = old }
})

test('an explicit Notebook review does not silently read legacy Documents when pages are absent', () => {
  const writing = act(owner, owner, 'create', { name: 'Legacy only review' }).id
  act(owner, writing, 'save', { base: 0, title: 'Old document', body: 'Do not read as a Notebook' })
  expect(() => act(owner, writing, 'ask', { text: 'Review Notebook pages.' }))
    .toThrow('No saved Notebook pages')
})

test('a Notebook review cannot publish a finding with a fabricated page quote', async () => {
  const created = savePage(owner, space, epoch, book.id, null, 0, 'Review source',
    tree('The owner must invite a second member'), id())
  const job = ask(owner, space, { page: { id: created.id, head: 1 },
    text: 'Review this Notebook page.' })
  const old = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ choices: [{ message: { content:
    JSON.stringify({ findings: [{ quote: 'A fabricated requirement', item: 'Invented test' }] }) } }],
    usage: { prompt_tokens: 20, completion_tokens: 8 } })) as any
  try {
    await execute(job, 1)
    expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('queued')
    await execute(job, 2)
  } finally { globalThis.fetch = old }
  const result = one('SELECT state,findings,detail FROM jobs WHERE id=?', job)
  expect(result.state).toBe('blocked')
  expect(result.findings).toBeNull()
  expect(result.detail).toContain('invalid review')
})

test('a changed page or revoked member cannot send a stale page to the model', async () => {
  const changed = ask(member, space)
  savePage(owner, space, epoch, book.id, saved.id, 1, 'Release plan', tree('Updated pilot'), id())
  const old = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => { calls++; throw Error('Unexpected model call') }) as any
  try {
    await execute(changed, 1)
    expect(one('SELECT state FROM jobs WHERE id=?', changed).state).toBe('blocked')
    expect(() => ask(member, space)).toThrow('Notebook page changed')
    const fresh = ask(member, space, { page: { id: saved.id, head: 2 } })
    run('DELETE FROM members WHERE space=? AND person=?', space, member)
    await execute(fresh, 1)
    expect(one('SELECT state FROM jobs WHERE id=?', fresh).state).toBe('blocked')
    expect(calls).toBe(0)
    expect(() => ask(outsider, space, { page: { id: saved.id, head: 2 } })).toThrow()
  } finally { globalThis.fetch = old }
})

test('a page changed during inference cannot publish the model result', async () => {
  const current = savePage(owner, space, epoch, book.id, null, 0,
    'Later page', tree('Initial text'), id())
  const job = ask(owner, space, { page: { id: current.id, head: current.version } })
  const old = globalThis.fetch
  globalThis.fetch = (async () => {
    savePage(owner, space, epoch, book.id, current.id, 1, 'Later page', tree('Revised text'), id())
    return Response.json({ choices: [{ message: { content: 'Ready to ship.' } }],
      usage: { prompt_tokens: 12, completion_tokens: 5 } })
  }) as any
  try { await execute(job, 1) } finally { globalThis.fetch = old }
  const result = one('SELECT state,detail,usage FROM jobs WHERE id=?', job)
  expect(result.state).toBe('blocked')
  expect(result.detail).toContain('Notebook page changed')
  expect(result.usage).toBeNull()
})

test('a selected page stays the request context instead of invoking Space shortcuts', () => {
  const current = { id: saved.id, head: one('SELECT head FROM notebook_pages WHERE id=?', saved.id).head }
  const job = ask(owner, space, { page: current, text: 'Where are we?' })
  expect(one('SELECT kind FROM jobs WHERE id=?', job).kind).toBe('answer')
  expect(() => ask(owner, owner, { page: current, text: 'Remember this forever' }))
    .toThrow('Ask about one saved Notebook page')
})

test('a page in another Space and a revoked Notebook grant cannot be used', async () => {
  const otherSpace = act(owner, owner, 'create', { name: 'Other writing' }).id
  const otherEpoch = access(owner, otherSpace).epoch
  const otherBook = createNotebook(owner, otherSpace, otherEpoch, 'Private book', id())
  const otherPage = savePage(owner, otherSpace, otherEpoch, otherBook.id, null, 0,
    'Private page', tree('Not shared with this Space'), id())
  expect(() => ask(owner, space, { page: { id: otherPage.id, head: 1 } })).toThrow()
  const current = { id: saved.id, head: one('SELECT head FROM notebook_pages WHERE id=?', saved.id).head }
  const job = ask(owner, space, { page: current })
  notebookHost.setGrant(owner, space, epoch, 'notebooks', ['list'])
  const old = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => { calls++; throw Error('Unexpected model call') }) as any
  try { await execute(job, 1) } finally { globalThis.fetch = old }
  expect(calls).toBe(0)
  expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('blocked')
})
