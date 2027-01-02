import { expect, test } from 'bun:test'
import './home'

const { id, one, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { codingHost, codeJobAction, claimCodeJob, codeJobReceipt, claimCodeTool,
  activeCodeTool, codeToolReceipt, codeJobEvidence, queueCodeTool, revokeCodeSource } =
  await import('../../src/server/coding-plugin')
const { executeCode, nextCodeJob } = await import('../../src/server/code-agent')
const { takeDeviceWork, appendDeviceChunk, completeDeviceWork } =
  await import('../../src/server/device-work')

const base = 'a'.repeat(40)
const diff = 'b'.repeat(64)

function prepared() {
  const owner = id(), member = id(), device = id()
  run('INSERT INTO people VALUES(?,?,1,NULL),(?,?,1,NULL)',
    owner, 'Owner', member, 'Member')
  const space = command(owner, { action: 'create', scope: owner, key: id(), name: 'Code' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", space, member)
  run('INSERT INTO agent_devices(id,person,credential,label,public_key,created) VALUES(?,?,?,?,?,?)',
    device, owner, id(), 'Mac', Buffer.from(id()), Date.now())
  codingHost.setGrant(owner, space, 1, 'coding', ['list','offer','request'])
  const source = codingHost.invoke(owner, space, 2, 'coding', 'offer', {
    device, root: '/Users/owner/Code', repository: 'zubair-io/Maple',
  }, id()) as any
  const job = codingHost.invoke(member, space, 2, 'coding', 'request', {
    source: source.id, brief: 'Fix the title in src/view.ts',
  }, id()) as any
  codeJobAction(owner, job.id, 'authorize')
  const claim = claimCodeJob(owner, device) as any
  codeJobReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'prepared',
    detail: `Isolated worktree prepared at HEAD ${base}.` })
  run("UPDATE spaces SET model='test-model' WHERE id=?", space)
  return { owner, member, device, space, source, job, generation: claim.generation }
}

function toolReceipt(owner: string, device: string, command: string, detail: string) {
  const claim = claimCodeTool(owner, device) as any
  expect(claim.command).toBe(command)
  return codeToolReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'success', detail })
}

test('coding loop records model decisions, checks one diff on Mac, and stops at review', async () => {
  const { owner, member, device, space, job, generation } = prepared()
  const answers = [
    { action: 'tool', command: 'list', input: {} },
    { action: 'tool', command: 'read', input: { path: 'src/view.ts' } },
    { action: 'tool', command: 'replace', input: {
      path: 'src/view.ts', old: 'Old title', new: 'New title' } },
    { action: 'finish' }, { action: 'finish' }, { action: 'finish' },
  ]
  let calls = 0
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: any, init: any) => {
    const request = JSON.parse(init.body)
    expect(request.model).toBe('test-model')
    expect(request.reasoning_effort).toBe('low')
    expect(request.messages[1].content).toContain('Fix the title')
    if (calls === 1) {
      const context = JSON.parse(request.messages[1].content)
      expect(context.visited
        .some((entry: any) => entry.command === 'list')).toBe(true)
      expect(context.tools.at(-1).result.detail.entries[0].name).toBe('src')
    }
    const answer = answers[calls++]
    return Response.json({ choices: [{ finish_reason: 'stop',
      message: { content: calls === 1 ?
        'Inspecting the repository.\n' + JSON.stringify(answer) : JSON.stringify(answer) } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 } })
  }) as typeof fetch
  try {
    expect(nextCodeJob()).not.toBeNull()
    expect(await executeCode(job.id, generation)).toBe('wait')
    expect(toolReceipt(owner, device, 'list', JSON.stringify({ path: '', after: '',
      entries: [{ name: 'src', kind: 'directory' }], truncated: false })))
      .toMatchObject({ state: 'completed' })
    expect(await executeCode(job.id, generation)).toBe('wait')
    expect(await executeCode(job.id, generation)).toBe('wait')
    toolReceipt(owner, device, 'read', JSON.stringify({ text: 'Old title' }))
    await executeCode(job.id, generation)
    await executeCode(job.id, generation)
    toolReceipt(owner, device, 'replace', JSON.stringify({ changed: true }))
    await executeCode(job.id, generation)
    await executeCode(job.id, generation)
    expect(toolReceipt(owner, device, 'test', JSON.stringify({ base,
      runner: 'bun test', check: 'passed', exit: 0, diff_sha256: diff,
      output: '1 pass' }))).toMatchObject({ state: 'completed' })
    await executeCode(job.id, generation)
    await executeCode(job.id, generation)
    expect(toolReceipt(owner, device, 'verify', JSON.stringify({ base,
      check: 'passed', diff_sha256: diff, files: ['src/view.ts'], excerpt: 'diff' })))
      .toMatchObject({ state: 'completed' })
    await executeCode(job.id, generation)
    expect(await executeCode(job.id, generation)).toBe('done')
  } finally { globalThis.fetch = original }
  expect(calls).toBe(6)
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('ready_for_review')
  expect(one("SELECT COUNT(*) n FROM calls WHERE job=? AND kind='code'", job.id).n).toBe(6)
  expect(nextCodeJob()?.id).not.toBe(job.id)
  expect(one('SELECT actor FROM code_jobs WHERE id=?', job.id).actor).toBe(member)
  expect(one('SELECT space FROM code_jobs WHERE id=?', job.id).space).toBe(space)
})

test('a new plugin file is a bounded, idempotent isolated coding action', async () => {
  const { owner, member, device, space, job, generation } = prepared()
  const operation = id()
  const input = { path: 'plugins/demo/manifest.json', text: '{"id":"demo"}' }
  expect(queueCodeTool(member, job.id, operation, 'create', input))
    .toMatchObject({ id: operation, state: 'queued' })
  expect(queueCodeTool(member, job.id, operation, 'create', input))
    .toMatchObject({ id: operation, state: 'queued' })
  expect(() => queueCodeTool(member, job.id, operation, 'create',
    { ...input, text: 'changed' })).toThrow()
  expect(() => queueCodeTool(member, job.id, id(), 'create',
    { path: '.env.local', text: 'secret' })).toThrow()
  expect(() => queueCodeTool(member, job.id, id(), 'create',
    { path: 'plugins/demo/too-large.ts', text: 'x'.repeat(16_385) })).toThrow()
  const claim = claimCodeTool(owner, device) as any
  expect(claim).toMatchObject({ command: 'create', input })
  expect(codeToolReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'success', detail: '{"bytes":13}' }))
    .toMatchObject({ state: 'completed' })
  expect(codeJobEvidence(member, space, job.id)).toMatchObject({ generation,
    tests: { state: 'pending' }, verification: { state: 'pending' } })
})

test('coding search returns bounded tracked paths before editing', () => {
  const { owner, member, device, job } = prepared()
  const operation = id()
  expect(queueCodeTool(member, job.id, operation, 'search',
    { query: 'starter.text' })).toMatchObject({ state: 'queued' })
  expect(() => queueCodeTool(member, job.id, id(), 'search',
    { query: '\n' })).toThrow()
  const claim = claimCodeTool(owner, device) as any
  expect(claim).toMatchObject({ command: 'search', input: { query: 'starter.text' } })
  expect(codeToolReceipt(owner, device, { id: claim.id,
    generation: claim.generation, lease: claim.lease, outcome: 'success',
    detail: JSON.stringify({ query: 'starter.text',
      paths: ['plugins/sdk/template/plugin.ts'], truncated: false }) }))
    .toMatchObject({ state: 'completed' })
})

test('one response containing two actions dispatches only the first', async () => {
  const { owner, device, job, generation } = prepared()
  const original = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ choices: [{
    finish_reason: 'stop', message: { content:
      'Reading both files.' +
      JSON.stringify({ action: 'tool', command: 'read',
        input: { path: 'plugins/sdk/template/plugin.ts' } }) +
      JSON.stringify({ action: 'tool', command: 'read',
        input: { path: 'tests/app/plugin-sdk.test.ts' } }),
    } }], usage: { prompt_tokens: 20, completion_tokens: 30 } })) as typeof fetch
  try { expect(await executeCode(job.id, generation)).toBe('wait') }
  finally { globalThis.fetch = original }
  expect(claimCodeTool(owner, device)).toMatchObject({ command: 'read',
    input: { path: 'plugins/sdk/template/plugin.ts' } })
  expect(claimCodeTool(owner, device)).toBeNull()
})

test('a committed scoped Bun test script produces valid Mac evidence', () => {
  const { owner, member, device, space, job } = prepared()
  queueCodeTool(member, job.id, id(), 'test', {})
  const claim = claimCodeTool(owner, device) as any
  expect(codeToolReceipt(owner, device, { id: claim.id,
    generation: claim.generation, lease: claim.lease, outcome: 'success',
    detail: JSON.stringify({ base, runner: 'bun test tests/app',
      check: 'passed', exit: 0, diff_sha256: diff, output: '231 pass' }) }))
    .toMatchObject({ state: 'completed' })
  expect(codeJobEvidence(member, space, job.id).tests.evidence.runner)
    .toBe('bun test tests/app')
})

test('the coding model can ask for a new plugin file without host shell access', async () => {
  const { owner, device, job, generation } = prepared()
  const original = globalThis.fetch
  globalThis.fetch = (async () => Response.json({ choices: [{ message: {
    content: JSON.stringify({ action: 'tool', command: 'create', input: {
      path: 'plugins/demo/manifest.json', text: '{"id":"demo"}',
    } }),
  } }], usage: { prompt_tokens: 10, completion_tokens: 10 } })) as typeof fetch
  try { expect(await executeCode(job.id, generation)).toBe('wait') }
  finally { globalThis.fetch = original }
  expect(claimCodeTool(owner, device)).toMatchObject({ command: 'create',
    input: { path: 'plugins/demo/manifest.json', text: '{"id":"demo"}' } })
})

test('a created file makes earlier test and diff receipts stale', () => {
  const { owner, member, device, space, job } = prepared()
  queueCodeTool(member, job.id, id(), 'test', {})
  toolReceipt(owner, device, 'test', JSON.stringify({ base, runner: 'bun test',
    check: 'passed', exit: 0, diff_sha256: diff, output: '1 pass' }))
  queueCodeTool(member, job.id, id(), 'verify', {})
  toolReceipt(owner, device, 'verify', JSON.stringify({ base, check: 'passed',
    diff_sha256: diff, files: ['README.md'], excerpt: 'diff' }))
  expect(codeJobEvidence(member, space, job.id)).toMatchObject({
    tests: { state: 'completed' }, verification: { state: 'completed' } })
  queueCodeTool(member, job.id, id(), 'create', {
    path: 'plugins/demo/manifest.json', text: '{"id":"demo"}' })
  expect(codeJobEvidence(member, space, job.id)).toMatchObject({
    tests: { state: 'pending' }, verification: { state: 'pending' } })
})

test('revoking a source fences an already claimed create operation', () => {
  const { owner, member, device, source, job } = prepared()
  queueCodeTool(member, job.id, id(), 'create', {
    path: 'plugins/demo/manifest.json', text: '{"id":"demo"}' })
  const claim = claimCodeTool(owner, device) as any
  expect(activeCodeTool(owner, device, claim)).toEqual({ active: true })
  revokeCodeSource(owner, source.id)
  expect(activeCodeTool(owner, device, claim)).toEqual({ active: false })
  expect(() => codeToolReceipt(owner, device, { id: claim.id,
    generation: claim.generation, lease: claim.lease, outcome: 'success',
    detail: '{"bytes":13}' })).toThrow()
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('stopped')
})

test('interrupted model call is visible and never replayed automatically', async () => {
  const { job, generation } = prepared()
  const attempt = id()
  run("INSERT INTO code_agent_steps VALUES(?,?,0,'calling',?,'test-model',NULL,?,NULL,?)",
    job.id, generation, attempt, id(), Date.now() - 300000)
  run('INSERT INTO calls(attempt,job,generation,remote) VALUES(?,?,?,1)',
    attempt, job.id, generation * 1000)
  const original = globalThis.fetch
  globalThis.fetch = (async () => { throw Error('The model must not be called again') }) as typeof fetch
  try { expect(await executeCode(job.id, generation)).toBe('done') }
  finally { globalThis.fetch = original }
  expect(one('SELECT state,detail FROM code_jobs WHERE id=?', job.id))
    .toMatchObject({ state: 'blocked' })
  expect(one('SELECT detail FROM code_jobs WHERE id=?', job.id).detail)
    .toContain('unknown after interruption')
})

test('a restart before reserving a model call safely retries the step', async () => {
  const { job, generation } = prepared()
  run("INSERT INTO code_agent_steps VALUES(?,?,0,'calling',?,'test-model',NULL,?,NULL,?)",
    job.id, generation, id(), id(), Date.now() - 300000)
  expect(await executeCode(job.id, generation)).toBe('wait')
  expect(one('SELECT COUNT(*) n FROM code_agent_steps WHERE job=?', job.id).n).toBe(0)
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('verifying')
})

test('a model switch discards the old action and continues with the new model', async () => {
  const { job, generation, space } = prepared()
  let calls = 0
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: any, init: any) => {
    const packet = JSON.parse(init.body)
    if (calls++ === 0) {
      expect(packet.model).toBe('test-model')
      run("UPDATE spaces SET model='second-model' WHERE id=?", space)
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        action: 'tool', command: 'replace', input: {
          path: 'src/view.ts', old: 'old', replacement: 'stale' } }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 } })
    }
    expect(packet.model).toBe('second-model')
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      action: 'block', reason: 'Need a smaller task' }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } })
  }) as typeof fetch
  try {
    expect(await executeCode(job.id, generation)).toBe('wait')
    expect(one('SELECT COUNT(*) n FROM code_tools WHERE job=?', job.id).n).toBe(0)
    expect(await executeCode(job.id, generation)).toBe('done')
  } finally { globalThis.fetch = original }
  expect(calls).toBe(2)
  expect(one('SELECT state,detail FROM code_jobs WHERE id=?', job.id))
    .toMatchObject({ state: 'blocked', detail: 'Need a smaller task' })
})

test('stopping a job during inference never dispatches the late model action', async () => {
  const { owner, job, generation } = prepared()
  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    codeJobAction(owner, job.id, 'stop')
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      action: 'tool', command: 'list', input: {} }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } })
  }) as typeof fetch
  try { expect(await executeCode(job.id, generation)).toBe('done') }
  finally { globalThis.fetch = original }
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('stopped')
  expect(one('SELECT COUNT(*) n FROM code_tools WHERE job=?', job.id).n).toBe(0)
})

test('a busy local model slot waits without spending a coding step', async () => {
  const { job, generation } = prepared()
  const blocker = id()
  run("INSERT INTO calls(attempt,slot,remote) VALUES(?,'busy',0)", blocker)
  const original = globalThis.fetch
  globalThis.fetch = (async () => { throw Error('The model slot is occupied') }) as typeof fetch
  try { expect(await executeCode(job.id, generation)).toBe('wait') }
  finally { globalThis.fetch = original; run('DELETE FROM calls WHERE attempt=?', blocker) }
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('verifying')
  expect(one('SELECT COUNT(*) n FROM code_agent_steps WHERE job=?', job.id).n).toBe(0)
})

test('a Space can run its coding model through the authorized Mac proxy', async () => {
  const { owner, device, space, job, generation } = prepared()
  run('UPDATE agent_devices SET last_seen=?,model_ready=1 WHERE id=?', Date.now(), device)
  run(`INSERT INTO provider_connections(scope,endpoint,credential,version,owner)
    VALUES(?,?,?,?,?)`, owner, 'jm-device://' + device, new Uint8Array(), 1, owner)
  run('INSERT INTO provider_shares(space,connection) VALUES(?,?)', space, owner)
  const executing = executeCode(job.id, generation)
  let work: any = null
  for (let i = 0; i < 40 && !work; i++) {
    work = takeDeviceWork(device, owner)
    if (!work) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(work).toMatchObject({ purpose: 'code', model: 'test-model', scope: space })
  expect(JSON.parse(work.payload).response_format).toEqual({ type: 'json_object' })
  const answer = JSON.stringify({ action: 'block', reason: 'Needs a test fixture' })
  expect(appendDeviceChunk(device, owner, { id: work.id, lease: work.lease,
    sequence: 0, text: answer })).toEqual({ accepted: true })
  expect(() => completeDeviceWork(device, owner, { id: work.id, lease: work.lease,
    result: { choices: [{ message: { content: 'Different' } }] } })).toThrow()
  completeDeviceWork(device, owner, { id: work.id, lease: work.lease,
    result: { choices: [{ message: { content: answer }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 23, completion_tokens: 8 } } })
  expect(await executing).toBe('done')
  expect(one('SELECT state,detail FROM code_jobs WHERE id=?', job.id))
    .toMatchObject({ state: 'blocked', detail: 'Needs a test fixture' })
  expect(one("SELECT actual,credential_owner FROM calls WHERE job=? AND kind='code'", job.id))
    .toEqual({ actual: 31, credential_owner: owner })
})

test('a saved coding action dispatches exactly once after a coordinator restart', async () => {
  const { job, generation } = prepared()
  const operation = id(), attempt = id()
  run(`INSERT INTO code_agent_steps VALUES(?,?,0,'dispatching',?,'test-model',?,?,NULL,?)`,
    job.id, generation, attempt, JSON.stringify({ action: 'tool',
      command: 'list', input: {} }), operation, Date.now())
  expect(await executeCode(job.id, generation)).toBe('wait')
  expect(await executeCode(job.id, generation)).toBe('wait')
  expect(one('SELECT COUNT(*) n FROM code_tools WHERE id=?', operation).n).toBe(1)
  expect(one('SELECT state FROM code_agent_steps WHERE job=?', job.id).state)
    .toBe('waiting_tool')
})

test('revoking repository authority stops the coordinator before another call', async () => {
  const { owner, source, job, generation } = prepared()
  revokeCodeSource(owner, source.id)
  const original = globalThis.fetch
  globalThis.fetch = (async () => { throw Error('Revoked job called the model') }) as typeof fetch
  try { expect(await executeCode(job.id, generation)).toBe('done') }
  finally { globalThis.fetch = original }
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('stopped')
  expect(one('SELECT COUNT(*) n FROM code_agent_steps WHERE job=?', job.id).n).toBe(0)
})

test('one malformed model response gets a bounded correction, not a false finish', async () => {
  const { job, generation } = prepared()
  let calls = 0
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: any, init: any) => {
    const packet = JSON.parse(init.body)
    if (calls++ === 1) expect(packet.messages[1].content).toContain('Invalid model action:')
    return Response.json({ choices: [{ message: { content: 'This is not JSON' } }],
      usage: { prompt_tokens: 12, completion_tokens: 7 } })
  }) as typeof fetch
  try {
    expect(await executeCode(job.id, generation)).toBe('wait')
    expect(await executeCode(job.id, generation)).toBe('done')
  } finally { globalThis.fetch = original }
  expect(calls).toBe(2)
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('blocked')
  expect(one('SELECT COUNT(*) n FROM code_tools WHERE job=?', job.id).n).toBe(0)
})
