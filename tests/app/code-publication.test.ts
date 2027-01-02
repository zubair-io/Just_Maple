import { expect, test } from 'bun:test'
import './home'

const { hash, id, one, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { codingHost, codeJobAction, claimCodeJob, codeJobReceipt,
  claimCodeTool, codeToolReceipt, queueCodeTool, revokeCodeSource } =
  await import('../../src/server/coding-plugin')
const { activeCodePublication, approveCodePublication, claimCodePublication,
  codePublication, codePublicationReceipt, prepareCodePublication } =
  await import('../../src/server/code-publication')
const { executeCodeReview } = await import('../../src/server/code-review')
const { executeCode } = await import('../../src/server/code-agent')
const { takeDeviceWork, appendDeviceChunk, completeDeviceWork } =
  await import('../../src/server/device-work')

const base = 'a'.repeat(40)
const diff = 'b'.repeat(64)

function queuedReview(actor: string, job: string) {
  prepareCodePublication(actor, job)
  return { job, generation: one('SELECT generation FROM code_jobs WHERE id=?', job).generation }
}

function fixture() {
  const owner = id(), member = id(), device = id()
  run('INSERT INTO people VALUES(?,?,1,NULL),(?,?,1,NULL)',
    owner, 'Owner', member, 'Member')
  const space = command(owner, { action: 'create', scope: owner, key: id(), name: 'Code' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", space, member)
  run('INSERT INTO agent_devices(id,person,credential,label,public_key,created) VALUES(?,?,?,?,?,?)',
    device, owner, id(), 'Mac', Buffer.from(id()), Date.now())
  codingHost.setGrant(owner, space, 1, 'coding', ['list', 'offer', 'request'])
  const source = codingHost.invoke(owner, space, 2, 'coding', 'offer', {
    device, root: '/Users/owner/Code', repository: 'zubair-io/Maple',
  }, id()) as any
  const job = codingHost.invoke(member, space, 2, 'coding', 'request', {
    source: source.id, brief: 'Fix issue #209: the title',
  }, id()) as any
  codeJobAction(owner, job.id, 'authorize')
  const claim = claimCodeJob(owner, device) as any
  codeJobReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'prepared',
    detail: `Isolated worktree prepared at HEAD ${base}.` })
  run("UPDATE spaces SET model='test-model' WHERE id=?", space)
  return { owner, member, device, space, source, job }
}

function receipt(owner: string, device: string, command: string, detail: string) {
  const claim = claimCodeTool(owner, device) as any
  expect(claim.command).toBe(command)
  codeToolReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'success', detail })
}

function passing(owner: string, member: string, device: string, job: string,
                 patch = 'diff', digest = diff) {
  queueCodeTool(member, job, id(), 'test', {})
  receipt(owner, device, 'test', JSON.stringify({ base, runner: 'bun test',
    check: 'passed', exit: 0, diff_sha256: digest, output: '1 pass' }))
  queueCodeTool(member, job, id(), 'verify', {})
  receipt(owner, device, 'verify', JSON.stringify({ base, check: 'passed',
    diff_sha256: digest, files: ['src/view.ts'], excerpt: patch }))
  run("UPDATE code_jobs SET state='ready_for_review' WHERE id=?", job)
}

test('publication keeps one exact verified snapshot across retries', () => {
  const { owner, member, device, job } = fixture()
  expect(() => prepareCodePublication(member, job.id)).toThrow()
  passing(owner, member, device, job.id)
  const first = prepareCodePublication(member, job.id)
  expect(first).toMatchObject({ state: 'awaiting_review' })
  expect(first.digest).toHaveLength(64)
  expect(prepareCodePublication(owner, job.id)).toEqual(first)
  expect(codePublication(member, job.id)).toMatchObject({
    job: job.id, state: 'awaiting_review', digest: first.digest,
    review: null, approval: null, receipt: null })
  const saved = JSON.parse(one('SELECT snapshot FROM code_publications WHERE job=?', job.id).snapshot)
  expect(saved).toMatchObject({ repository: 'zubair-io/Maple', base,
    diff_sha256: diff, files: ['src/view.ts'], owner, actor: member })
  run("UPDATE code_publications SET state='blocked' WHERE job=?", job.id)
})

test('a separate read-only reviewer sees the complete checked patch, not coding history', async () => {
  const { owner, member, device, job } = fixture()
  const patch = 'diff --git a/src/view.ts b/src/view.ts\n+export const title = "Fixed"\n'
  passing(owner, member, device, job.id, patch, hash(patch))
  const queued = queuedReview(member, job.id)
  expect(queued).toMatchObject({ job: job.id })
  let calls = 0
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: any, init: any) => {
    calls++
    const request = JSON.parse(init.body)
    expect(request.messages[0].content).toContain('read-only code reviewer')
    expect(JSON.parse(request.messages[1].content).patch).toBe(patch)
    expect(request.messages[1].content).not.toContain('code_agent_steps')
    return Response.json({ choices: [{ finish_reason: 'stop', message: {
      content: JSON.stringify({ decision: 'pass', summary: 'No concrete defect found.',
        findings: [] }) } }], usage: { prompt_tokens: 50, completion_tokens: 20 } })
  }) as typeof fetch
  try { expect(await executeCodeReview(job.id, queued.generation)).toBe('done') }
  finally { globalThis.fetch = original }
  expect(calls).toBe(1)
  const reviewed = codePublication(member, job.id)
  expect(reviewed).toMatchObject({ state: 'review_passed',
    review: { decision: 'pass', findings: [] } })
  expect(() => approveCodePublication(member, job.id, reviewed.digest,
    'main', 'Fix title')).toThrow()
  expect(() => approveCodePublication(owner, job.id, '0'.repeat(64),
    'main', 'Fix title')).toThrow()
  expect(approveCodePublication(owner, job.id, reviewed.digest, 'main', 'Fix title'))
    .toMatchObject({ state: 'approved', digest: reviewed.digest, base: 'main',
      title: 'Fix title', head: 'just-maple/' + job.id })
  expect(approveCodePublication(owner, job.id, reviewed.digest, 'main', 'Fix title'))
    .toMatchObject({ state: 'approved', digest: reviewed.digest })
  expect(() => approveCodePublication(owner, job.id, reviewed.digest,
    'other', 'Fix title')).toThrow()
  const claim = claimCodePublication(owner, device)
  expect(claim).toMatchObject({ job: job.id,
    snapshot: { diff_sha256: hash(patch), repository: 'zubair-io/Maple' },
    approval: { base: 'main', head: 'just-maple/' + job.id,
      title: 'Fix title', issue: '209' } })
  expect(activeCodePublication(owner, device, claim)).toEqual({ active: true })
  run('UPDATE code_publications SET deadline=? WHERE job=?', Date.now() - 1, job.id)
  const retry = claimCodePublication(owner, device)
  expect(retry.lease).not.toBe(claim.lease)
  expect(activeCodePublication(owner, device, claim)).toEqual({ active: false })
  expect(activeCodePublication(owner, device, retry)).toEqual({ active: true })
  expect(codePublicationReceipt(owner, device, { job: job.id,
    generation: retry.generation, lease: retry.lease,
    outcome: 'blocked', detail: 'GitHub was temporarily unavailable' }))
    .toEqual({ accepted: true, state: 'blocked' })
  expect(() => approveCodePublication(owner, job.id, reviewed.digest,
    'other', 'Fix title')).toThrow()
  expect(approveCodePublication(owner, job.id, reviewed.digest, 'main', 'Fix title'))
    .toMatchObject({ state: 'approved' })
  const resumed = claimCodePublication(owner, device)
  expect(resumed.lease).not.toBe(retry.lease)
  const publication = { job: job.id, generation: resumed.generation, lease: resumed.lease,
    outcome: 'published', url: 'https://github.com/zubair-io/Maple/pull/123',
    commit: 'c'.repeat(40), diff_sha256: hash(patch),
    head: 'just-maple/' + job.id, base: 'main' }
  expect(() => codePublicationReceipt(owner, device, {
    ...publication, url: 'https://github.com/other/Maple/pull/123' })).toThrow()
  expect(() => codePublicationReceipt(owner, device, {
    ...publication, diff_sha256: '0'.repeat(64) })).toThrow()
  expect(codePublicationReceipt(owner, device, publication))
    .toEqual({ accepted: true, state: 'published' })
  expect(codePublicationReceipt(owner, device, publication))
    .toEqual({ accepted: true, state: 'published' })
  expect(one("SELECT actual FROM calls WHERE job=? AND kind='code-review'", job.id).actual).toBe(70)
  const legacy = JSON.parse(one('SELECT approval FROM code_publications WHERE job=?',
    job.id).approval)
  delete legacy.issue
  run('UPDATE code_publications SET approval=? WHERE job=?', JSON.stringify(legacy), job.id)
  expect(approveCodePublication(owner, job.id, reviewed.digest, 'main', 'Fix title'))
    .toMatchObject({ state: 'published', title: 'Fix title' })
  expect(approveCodePublication(owner, job.id, reviewed.digest, 'main', 'Fix title').issue)
    .toBeUndefined()
})

test('an incomplete patch blocks review before disclosing anything to a model', async () => {
  const { owner, member, device, job } = fixture()
  passing(owner, member, device, job.id)
  const queued = queuedReview(member, job.id)
  const original = globalThis.fetch
  globalThis.fetch = (async () => { throw Error('Review must not run on an excerpt') }) as typeof fetch
  try { expect(await executeCodeReview(job.id, queued.generation)).toBe('done') }
  finally { globalThis.fetch = original }
  expect(codePublication(owner, job.id)).toMatchObject({ state: 'blocked' })
  expect(one("SELECT COUNT(*) n FROM calls WHERE job=? AND kind='code-review'", job.id).n).toBe(0)
})

test('an interrupted review with a reserved model call is visible and never replayed', async () => {
  const { owner, member, device, job } = fixture()
  const patch = 'small complete patch'
  passing(owner, member, device, job.id, patch, hash(patch))
  const queued = queuedReview(member, job.id)
  const attempt = id()
  run("UPDATE code_publications SET state='reviewing',attempt=? WHERE job=?",
    attempt, job.id)
  run(`INSERT INTO calls(attempt,job,generation,kind,remote) VALUES(?,?,?,'code-review',1)`,
    attempt, job.id, queued.generation * 1000 + 900)
  const original = globalThis.fetch
  globalThis.fetch = (async () => { throw Error('Review must not repeat') }) as typeof fetch
  try { expect(await executeCodeReview(job.id, queued.generation)).toBe('done') }
  finally { globalThis.fetch = original }
  expect(codePublication(member, job.id)).toMatchObject({ state: 'blocked' })
})

test('revocation during review prevents a late model pass', async () => {
  const { owner, member, device, source, job } = fixture()
  const patch = 'small complete patch'
  passing(owner, member, device, job.id, patch, hash(patch))
  const queued = queuedReview(member, job.id)
  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    revokeCodeSource(owner, source.id)
    return Response.json({ choices: [{ finish_reason: 'stop', message: {
      content: '{"decision":"pass","summary":"No defects","findings":[]}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 10 } })
  }) as typeof fetch
  try { expect(await executeCodeReview(job.id, queued.generation)).toBe('done') }
  finally { globalThis.fetch = original }
  expect(one('SELECT state FROM code_publications WHERE job=?', job.id).state)
    .toBe('stopped')
})

test('a shared Mac model can review through its separately fenced device request', async () => {
  const { owner, member, device, space, job } = fixture()
  const patch = 'small complete patch'
  passing(owner, member, device, job.id, patch, hash(patch))
  const queued = queuedReview(member, job.id)
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), device)
  run(`INSERT INTO provider_connections(scope,endpoint,credential,version,owner)
    VALUES(?,?,?,?,?)`, owner, 'jm-device://' + device, new Uint8Array(), 1, owner)
  run('INSERT INTO provider_shares(space,connection) VALUES(?,?)', space, owner)
  const executing = executeCodeReview(job.id, queued.generation)
  let work: any = null
  for (let i = 0; i < 40 && !work; i++) {
    work = takeDeviceWork(device, owner)
    if (!work) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(work).toMatchObject({ purpose: 'code-review', scope: space, model: 'test-model' })
  const answer = '{"decision":"pass","summary":"No defects","findings":[]}'
  expect(appendDeviceChunk(device, owner, { id: work.id, lease: work.lease,
    sequence: 0, text: answer })).toEqual({ accepted: true })
  completeDeviceWork(device, owner, { id: work.id, lease: work.lease,
    result: { choices: [{ message: { content: answer }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11, completion_tokens: 7 } } })
  expect(await executing).toBe('done')
  expect(codePublication(member, job.id)).toMatchObject({ state: 'review_passed' })
  expect(one("SELECT actual FROM calls WHERE job=? AND kind='code-review'", job.id).actual).toBe(18)
})

test('concrete review findings return to the same coding job and require a fresh diff', async () => {
  const { owner, member, device, job } = fixture()
  const originalPatch = 'first complete patch'
  passing(owner, member, device, job.id, originalPatch, hash(originalPatch))
  const queued = queuedReview(member, job.id)
  const original = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ choices: [{ finish_reason: 'stop',
    message: { content: JSON.stringify({ decision: 'changes',
      summary: 'One behavior regression', findings: ['src/view.ts loses the empty title'] }) } }],
    usage: { prompt_tokens: 10, completion_tokens: 10 } })) as typeof fetch
  try { expect(await executeCodeReview(job.id, queued.generation)).toBe('done') }
  finally { globalThis.fetch = original }
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('verifying')
  expect(one('SELECT state FROM code_publications WHERE job=?', job.id).state)
    .toBe('changes_requested')
  const previousDigest = one('SELECT digest FROM code_publications WHERE job=?', job.id).digest
  const model = globalThis.fetch
  globalThis.fetch = (async (_url: any, init: any) => {
    const context = JSON.parse(JSON.parse(init.body).messages[1].content)
    expect(context.independent_review.findings).toEqual(['src/view.ts loses the empty title'])
    return Response.json({ choices: [{ finish_reason: 'stop',
      message: { content: '{"action":"block","reason":"Need a fixture"}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 10 } })
  }) as typeof fetch
  try { expect(await executeCode(job.id, queued.generation)).toBe('done') }
  finally { globalThis.fetch = model }
  run("UPDATE code_jobs SET state='verifying' WHERE id=?", job.id)
  queueCodeTool(member, job.id, id(), 'replace', {
    path: 'src/view.ts', old: 'Old title', replacement: 'Fixed title' })
  receipt(owner, device, 'replace', '{"changed":true}')
  const fixedPatch = 'second complete patch with empty title preserved'
  const fixedDiff = hash(fixedPatch)
  queueCodeTool(member, job.id, id(), 'test', {})
  receipt(owner, device, 'test', JSON.stringify({ base, runner: 'bun test',
    check: 'passed', exit: 0, diff_sha256: fixedDiff, output: '2 pass' }))
  queueCodeTool(member, job.id, id(), 'verify', {})
  receipt(owner, device, 'verify', JSON.stringify({ base, check: 'passed',
    diff_sha256: fixedDiff, files: ['src/view.ts'], excerpt: fixedPatch }))
  run("UPDATE code_jobs SET state='ready_for_review' WHERE id=?", job.id)
  expect(queuedReview(member, job.id)).toMatchObject({ job: job.id,
    generation: queued.generation })
  const refreshed = one('SELECT state,digest,review FROM code_publications WHERE job=?', job.id)
  expect(refreshed.state).toBe('awaiting_review')
  expect(refreshed.review).toBeNull()
  expect(one('SELECT COUNT(*) n FROM code_publication_reviews WHERE job=?', job.id).n).toBe(1)
  expect(refreshed.digest).not.toBe(previousDigest)
  run("UPDATE code_publications SET state='blocked' WHERE job=?", job.id)
})

test('publication cannot use changed checks or revoked repository authority', () => {
  const { owner, member, device, source, job } = fixture()
  passing(owner, member, device, job.id)
  prepareCodePublication(member, job.id)
  run("UPDATE code_tools SET result=REPLACE(result,?,?) WHERE job=? AND command='verify'",
    diff, 'c'.repeat(64), job.id)
  expect(() => codePublication(owner, job.id)).toThrow()
  run("UPDATE code_tools SET result=REPLACE(result,?,?) WHERE job=? AND command='verify'",
    'c'.repeat(64), diff, job.id)
  revokeCodeSource(owner, source.id)
  expect(() => codePublication(owner, job.id)).toThrow()
})
