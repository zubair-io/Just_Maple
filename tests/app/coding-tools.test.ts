import { expect, test } from 'bun:test'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import './home'

const { id, one, origin, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { activeCodeTool, claimCodeJob, claimCodeTool, codeJobAction, codeJobReceipt,
  codeJobEvidence, codeJobs, codeToolReceipt, codingHost, queueCodeTool, revokeCodeSource } =
  await import('../../src/server/coding-plugin')
const { codeToolStatus } = await import('../../src/server/coding-plugin')
const { authenticateAgentDevice, deviceMessage } = await import('../../src/server/agent-devices')
const base = 'a'.repeat(40)

function prepared() {
  const owner = id(), member = id(), device = id()
  run('INSERT INTO people VALUES(?,?,1,NULL),(?,?,1,NULL)', owner, 'Owner', member, 'Member')
  const space = command(owner, { action: 'create', scope: owner, key: id(), name: 'Code' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", space, member)
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  run('INSERT INTO agent_devices(id,person,credential,label,public_key,created) VALUES(?,?,?,?,?,?)',
    device, owner, id(), 'Mac',
    keys.publicKey.export({ format: 'der', type: 'spki' }), Date.now())
  codingHost.setGrant(owner, space, 1, 'coding', ['list', 'offer', 'request'])
  const source = codingHost.invoke(owner, space, 2, 'coding', 'offer', {
    device, root: '/Users/owner/Code', repository: 'zubair-io/Maple',
  }, id()) as any
  const job = codingHost.invoke(member, space, 2, 'coding', 'request', {
    source: source.id, brief: 'Fix a typo',
  }, id()) as any
  codeJobAction(owner, job.id, 'authorize')
  const claim = claimCodeJob(owner, device) as any
  codeJobReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'prepared',
    detail: `Isolated Git worktree prepared at source HEAD ${base}. Verification is pending.` })
  return { owner, member, device, space, source, job, claim, keys }
}

test('one prepared job can read and exactly replace a file with durable tool receipts', () => {
  const { owner, member, device, job } = prepared()
  const operation = id()
  const request = { path: 'src/view.ts' }
  expect(queueCodeTool(member, job.id, operation, 'read', request))
    .toEqual({ id: operation, state: 'queued' })
  expect(() => queueCodeTool(member, job.id, id(), 'read', request))
    .toThrow('current coding tool')
  expect(queueCodeTool(member, job.id, operation, 'read', request))
    .toEqual({ id: operation, state: 'queued' })
  expect(() => queueCodeTool(owner, job.id, id(), 'read', request)).toThrow()
  expect(() => queueCodeTool(member, job.id, operation, 'read',
    { path: 'src/other.ts' })).toThrow('changed')
  const claim = claimCodeTool(owner, device) as any
  expect(claim).toMatchObject({ id: operation, job: job.id,
    command: 'read', input: request, root: '/Users/owner/Code' })
  expect(activeCodeTool(owner, device, claim)).toEqual({ active: true })
  expect(activeCodeTool(owner, id(), claim)).toEqual({ active: false })
  const receipt = { id: claim.id, generation: claim.generation, lease: claim.lease,
    outcome: 'success', detail: '{"text":"hello"}' }
  expect(codeToolReceipt(owner, device, receipt)).toEqual({ accepted: true, state: 'completed' })
  expect(codeToolReceipt(owner, device, receipt)).toEqual({ accepted: true, state: 'completed' })
  expect(() => codeToolReceipt(owner, device, { ...receipt, detail: 'changed' }))
    .toThrow('changed')

  const edit = queueCodeTool(member, job.id, id(), 'replace', {
    path: 'src/view.ts', old: ' hello\n', replacement: ' Hello\n',
  })
  expect((claimCodeTool(owner, device) as any).input.old).toBe(' hello\n')
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('verifying')
  expect(edit.state).toBe('queued')
})

test('file discovery is a bounded typed operation with the normal device lease', () => {
  const { owner, member, device, space, job } = prepared()
  for (const path of ['../source.git', '/etc', 'src//private', '.ssh', '.GIT',
    'src/.env.local', 'src/secret.pem'])
    expect(() => queueCodeTool(member, job.id, id(), 'list', { path })).toThrow()
  expect(() => queueCodeTool(member, job.id, id(), 'list', { command: 'ls' }))
    .toThrow('Choose a directory')
  const key = id()
  expect(queueCodeTool(member, job.id, key, 'list', {}))
    .toEqual({ id: key, state: 'queued' })
  expect(queueCodeTool(member, job.id, key, 'list', { path: '' }))
    .toEqual({ id: key, state: 'queued' })
  const claim = claimCodeTool(owner, device) as any
  expect(claim).toMatchObject({ command: 'list', input: { path: '', after: '' } })
  expect(activeCodeTool(owner, device, claim)).toEqual({ active: true })
  const detail = JSON.stringify({ path: '', after: '', entries: [
    { name: 'README.md', kind: 'file' }, { name: 'src', kind: 'directory' } ],
    truncated: false })
  expect(codeToolReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'success', detail }))
    .toEqual({ accepted: true, state: 'completed' })
  expect(codeToolStatus(member, space, job.id, key)).toMatchObject({
    command: 'list', state: 'completed', result: { outcome: 'success', detail },
  })
  const page = queueCodeTool(member, job.id, id(), 'list', { after: 'README.md' })
  const next = claimCodeTool(owner, device) as any
  expect(next).toMatchObject({ id: page.id, input: { path: '', after: 'README.md' } })
  const second = JSON.stringify({ path: '', after: 'README.md', entries: [
    { name: 'src', kind: 'directory' } ], truncated: false })
  expect(codeToolReceipt(owner, device, { id: next.id, generation: next.generation,
    lease: next.lease, outcome: 'success', detail: second }))
    .toEqual({ accepted: true, state: 'completed' })
})

test('a signed file listing cannot disclose a protected or mismatched path', () => {
  const { owner, member, device, job } = prepared()
  for (const proof of [
    { path: '', after: '', entries: [{ name: '.env.local', kind: 'file' }], truncated: false },
    { path: 'other', after: '', entries: [{ name: 'README.md', kind: 'file' }], truncated: false },
  ]) {
    queueCodeTool(member, job.id, id(), 'list', {})
    const claim = claimCodeTool(owner, device) as any
    expect(codeToolReceipt(owner, device, { id: claim.id,
      generation: claim.generation, lease: claim.lease,
      outcome: 'success', detail: JSON.stringify(proof) }))
      .toEqual({ accepted: true, state: 'blocked' })
  }
})

test('file listing order follows UTF-8 filenames across Unicode planes', () => {
  const { owner, member, device, job } = prepared()
  queueCodeTool(member, job.id, id(), 'list', {})
  const claim = claimCodeTool(owner, device) as any
  const detail = JSON.stringify({ path: '', after: '', entries: [
    { name: '\uE000.ts', kind: 'file' }, { name: '🚀.ts', kind: 'file' } ],
    truncated: false })
  expect(codeToolReceipt(owner, device, { id: claim.id,
    generation: claim.generation, lease: claim.lease,
    outcome: 'success', detail })).toEqual({ accepted: true, state: 'completed' })
})

test('a fixed Mac check returns bounded diff evidence for one isolated revision', () => {
  const { owner, member, device, space, job } = prepared()
  expect(() => queueCodeTool(member, job.id, id(), 'verify', { command: 'npm test' }))
    .toThrow('no model-supplied command')
  const edit = queueCodeTool(member, job.id, id(), 'replace', {
    path: 'README.md', old: 'old', replacement: 'new',
  })
  const edited = claimCodeTool(owner, device) as any
  expect(edited.id).toBe(edit.id)
  codeToolReceipt(owner, device, { id: edited.id, generation: edited.generation,
    lease: edited.lease, outcome: 'success', detail: '{"sha256":"ok"}' })
  const check = queueCodeTool(member, job.id, id(), 'verify', {})
  const claimed = claimCodeTool(owner, device) as any
  expect(claimed).toMatchObject({ id: check.id, command: 'verify', input: {} })
  const evidence = { base, check: 'passed', files: ['README.md'],
    diff_sha256: 'b'.repeat(64), excerpt: 'diff --git a/README.md b/README.md' }
  const receipt = { id: claimed.id, generation: claimed.generation,
    lease: claimed.lease, outcome: 'success', detail: JSON.stringify(evidence) }
  expect(codeToolReceipt(owner, device, receipt)).toEqual({ accepted: true, state: 'completed' })
  expect(codeToolReceipt(owner, device, receipt)).toEqual({ accepted: true, state: 'completed' })
  expect(codeJobEvidence(member, space, job.id).verification)
    .toEqual({ state: 'completed', evidence })
  expect(codeToolStatus(member, space, job.id, check.id)).toMatchObject({
    command: 'verify', state: 'completed', result: { outcome: 'success' },
  })
  expect(() => codeToolStatus(id(), space, job.id, check.id)).toThrow('unavailable')
  expect(() => codeToolStatus(member, id(), job.id, check.id)).toThrow('unavailable')
  expect(codeJobs(member, space).find((item: any) => item.id === job.id).verification)
    .toBe('completed')
  expect(() => codeJobEvidence(id(), space, job.id)).toThrow('unavailable')
  queueCodeTool(member, job.id, id(), 'replace', {
    path: 'README.md', old: 'new', replacement: 'newer',
  })
  expect(codeJobEvidence(member, space, job.id).verification).toEqual({ state: 'pending' })
})

test('a fixed Bun test receipt is tied to the prepared source and current edit', () => {
  const { owner, member, device, space, job } = prepared()
  expect(() => queueCodeTool(member, job.id, id(), 'test', { command: 'curl example.com' }))
    .toThrow('no model-supplied command')
  const edit = queueCodeTool(member, job.id, id(), 'replace', {
    path: 'README.md', old: 'old', replacement: 'new',
  })
  const edited = claimCodeTool(owner, device) as any
  expect(edited.id).toBe(edit.id)
  codeToolReceipt(owner, device, { id: edited.id, generation: edited.generation,
    lease: edited.lease, outcome: 'success', detail: '{"sha256":"ok"}' })
  const testRun = queueCodeTool(member, job.id, id(), 'test', {})
  const claimed = claimCodeTool(owner, device) as any
  expect(claimed).toMatchObject({ id: testRun.id, command: 'test', input: {} })
  const evidence = { base, runner: 'bun test', check: 'passed', exit: 0,
    diff_sha256: 'b'.repeat(64), output: '1 pass\n0 fail' }
  const receipt = { id: claimed.id, generation: claimed.generation,
    lease: claimed.lease, outcome: 'success', detail: JSON.stringify(evidence) }
  expect(codeToolReceipt(owner, device, receipt)).toEqual({ accepted: true, state: 'completed' })
  expect(codeJobEvidence(member, space, job.id).tests)
    .toEqual({ state: 'completed', evidence })
  const check = queueCodeTool(member, job.id, id(), 'verify', {})
  const checked = claimCodeTool(owner, device) as any
  expect(checked.id).toBe(check.id)
  codeToolReceipt(owner, device, { id: checked.id, generation: checked.generation,
    lease: checked.lease, outcome: 'success', detail: JSON.stringify({ base,
      check: 'passed', files: ['README.md'], diff_sha256: 'c'.repeat(64), excerpt: '' }) })
  expect(codeJobEvidence(member, space, job.id).tests).toEqual({ state: 'stale' })
  expect(codeJobs(member, space).find((item: any) => item.id === job.id).tests).toBe('stale')
  queueCodeTool(member, job.id, id(), 'replace', {
    path: 'README.md', old: 'new', replacement: 'newer',
  })
  expect(codeJobEvidence(member, space, job.id).tests).toEqual({ state: 'pending' })
})

test('a mismatched or failed test receipt cannot pass', () => {
  const { owner, member, device, space, job } = prepared()
  for (const proof of [
    { base: 'c'.repeat(40), runner: 'bun test', check: 'passed', exit: 0,
      diff_sha256: 'b'.repeat(64), output: '' },
    { base, runner: 'bun test', check: 'passed', exit: 1,
      diff_sha256: 'b'.repeat(64), output: '' },
  ]) {
    queueCodeTool(member, job.id, id(), 'test', {})
    const claimed = claimCodeTool(owner, device) as any
    expect(codeToolReceipt(owner, device, { id: claimed.id,
      generation: claimed.generation, lease: claimed.lease,
      outcome: 'success', detail: JSON.stringify(proof) }))
      .toEqual({ accepted: true, state: 'blocked' })
    expect(codeJobEvidence(member, space, job.id).tests.state).toBe('blocked')
  }
})

test('failed and stale check receipts stay blocked, and later edits can retry', () => {
  const { owner, member, device, space, job } = prepared()
  queueCodeTool(member, job.id, id(), 'verify', {})
  const first = claimCodeTool(owner, device) as any
  expect(codeToolReceipt(owner, device, { id: first.id,
    generation: first.generation, lease: first.lease, outcome: 'success',
    detail: JSON.stringify({ base: 'c'.repeat(40), check: 'passed',
      files: ['README.md'], diff_sha256: 'd'.repeat(64), excerpt: '' }) }))
    .toEqual({ accepted: true, state: 'blocked' })
  expect(codeJobEvidence(member, space, job.id).verification.state).toBe('blocked')
  expect(codeJobs(member, space).find((item: any) => item.id === job.id).verification)
    .toBe('blocked')
  const forged = queueCodeTool(member, job.id, id(), 'verify', {})
  const forgedClaim = claimCodeTool(owner, device) as any
  expect(forgedClaim.id).toBe(forged.id)
  expect(codeToolReceipt(owner, device, { id: forged.id,
    generation: forgedClaim.generation, lease: forgedClaim.lease,
    outcome: 'success', detail: JSON.stringify({ base, check: 'passed',
      files: ['.env.local'], diff_sha256: 'd'.repeat(64), excerpt: '' }) }))
    .toEqual({ accepted: true, state: 'blocked' })
  const retry = queueCodeTool(member, job.id, id(), 'verify', {})
  const second = claimCodeTool(owner, device) as any
  expect(second.id).toBe(retry.id)
  expect(codeToolReceipt(owner, device, { id: second.id,
    generation: second.generation, lease: second.lease, outcome: 'blocked',
    detail: '{"check":"failed","reason":"Git diff whitespace check failed"}' }))
    .toEqual({ accepted: true, state: 'blocked' })
  codeJobAction(member, job.id, 'stop')
  expect(() => codeToolReceipt(owner, device, { id: second.id,
    generation: second.generation, lease: second.lease,
    outcome: 'blocked', detail: 'late' })).toThrow('Coding job changed')
})

test('unsafe paths and large edits cannot become coding tools', () => {
  const { member, job } = prepared()
  for (const path of ['/etc/passwd', '../source.git/config', 'a//b', 'a/./b',
    'a/../b', 'a\\b', 'a\nb', '.git/config', '.env', 'config/.env.local',
    'keys/dev.pem', '.ssh/id_rsa', 'config/.ENV.LOCAL'])
    expect(() => queueCodeTool(member, job.id, id(), 'read', { path })).toThrow()
  expect(() => queueCodeTool(member, job.id, id(), 'shell', { path: 'file' })).toThrow()
  expect(() => queueCodeTool(member, job.id, id(), 'replace', {
    path: 'file', old: 'x', replacement: 'x'.repeat(20_000),
  })).toThrow()
})

test('stop, revocation and expiry fence late file-operation receipts', () => {
  const { owner, member, device, source, job } = prepared()
  queueCodeTool(member, job.id, id(), 'read', { path: 'README.md' })
  const claim = claimCodeTool(owner, device) as any
  codeJobAction(member, job.id, 'stop')
  expect(activeCodeTool(owner, device, claim)).toEqual({ active: false })
  expect(() => codeToolReceipt(owner, device, { id: claim.id,
    generation: claim.generation, lease: claim.lease,
    outcome: 'success', detail: '{"text":"late"}' })).toThrow('lease changed')
  expect(one('SELECT state FROM code_tools WHERE id=?', claim.id).state).toBe('stopped')

  const next = prepared()
  queueCodeTool(next.member, next.job.id, id(), 'read', { path: 'README.md' })
  const late = claimCodeTool(next.owner, next.device) as any
  revokeCodeSource(next.owner, next.source.id)
  expect(activeCodeTool(next.owner, next.device, late)).toEqual({ active: false })
  expect(() => codeToolReceipt(next.owner, next.device, { id: late.id,
    generation: late.generation, lease: late.lease,
    outcome: 'success', detail: '{"text":"late"}' })).toThrow('lease changed')
  expect(source.id).not.toBe(next.source.id)

  const last = prepared()
  queueCodeTool(last.member, last.job.id, id(), 'read', { path: 'README.md' })
  const expired = claimCodeTool(last.owner, last.device) as any
  run('UPDATE code_tools SET deadline=? WHERE id=?', Date.now() - 1, expired.id)
  expect(activeCodeTool(last.owner, last.device, expired)).toEqual({ active: false })
  expect(() => codeToolReceipt(last.owner, last.device, { id: expired.id,
    generation: expired.generation, lease: expired.lease,
    outcome: 'success', detail: '{"text":"late"}' })).toThrow('expired')
})

test('a registered Mac signs the tool claim, check and receipt', async () => {
  const { owner, member, device, job, keys } = prepared()
  queueCodeTool(member, job.id, id(), 'read', { path: 'README.md' })
  function proof(path: string, input: unknown) {
    const body = input === null ? new Uint8Array() :
      new TextEncoder().encode(JSON.stringify(input))
    const time = String(Date.now())
    const nonce = randomBytes(32).toString('base64url')
    const signature = sign('sha256', Buffer.from(deviceMessage('POST', path, time, nonce, body)),
      keys.privateKey).toString('base64url')
    return new Request(origin + path, { method: 'POST', body: body.length ? body : undefined,
      headers: { 'X-JM-Device': device, 'X-JM-Time': time,
        'X-JM-Nonce': nonce, 'X-JM-Signature': signature } })
  }
  const claimed = await authenticateAgentDevice(proof('/device/code-tool-next', null),
    '/device/code-tool-next')
  const tool = claimCodeTool(claimed.person, claimed.device) as any
  const identity = { id: tool.id, generation: tool.generation, lease: tool.lease }
  const checked = await authenticateAgentDevice(proof('/device/code-tool-check', identity),
    '/device/code-tool-check')
  expect(activeCodeTool(checked.person, checked.device, identity)).toEqual({ active: true })
  const receipt = { ...identity, outcome: 'success', detail: '{"text":"Read in sandbox"}' }
  const sent = await authenticateAgentDevice(proof('/device/code-tool-receipt', receipt),
    '/device/code-tool-receipt')
  expect(codeToolReceipt(sent.person, sent.device, receipt))
    .toEqual({ accepted: true, state: 'completed' })
})
