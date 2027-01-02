import { expect, test } from 'bun:test'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import './home'

const { id, one, origin, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { activeCodeJob, claimCodeJob, codeJobAction, codeJobReceipt, codeJobs, codingHost,
  revokeCodeSource } = await import('../../src/server/coding-plugin')
const { authenticateAgentDevice, deviceMessage } = await import('../../src/server/agent-devices')

function fixture() {
  const owner = id(), member = id(), outsider = id(), device = id()
  for (const person of [owner, member, outsider])
    run('INSERT INTO people VALUES(?,?,1,NULL)', person, person)
  const space = command(owner, { action: 'create', scope: owner,
    key: id(), name: 'Coding' }).id
  run("INSERT INTO members VALUES(?,?,'editor')", space, member)
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  run('INSERT INTO agent_devices(id,person,credential,label,public_key,created) VALUES(?,?,?,?,?,?)',
    device, owner, id(), 'Owner Mac',
    keys.publicKey.export({ format: 'der', type: 'spki' }), Date.now())
  codingHost.setGrant(owner, space, 1, 'coding', ['list', 'offer', 'request'])
  const source = codingHost.invoke(owner, space, 2, 'coding', 'offer', {
    device, root: '/Users/owner/Maple', repository: 'zubair-io/Maple',
  }, id()) as any
  return { owner, member, outsider, device, space, source, keys }
}

test('a member requests a coding job, but only the source owner may queue it', () => {
  const { owner, member, outsider, device, space, source } = fixture()
  const operation = id()
  const input = { source: source.id, brief: 'Fix the image orientation issue' }
  const job = codingHost.invoke(member, space, 2, 'coding', 'request', input, operation) as any
  expect(codingHost.invoke(member, space, 2, 'coding', 'request', input, operation)).toEqual(job)
  expect(job.state).toBe('waiting_permission')
  expect(claimCodeJob(owner, device)).toBeNull()
  expect(() => codeJobAction(member, job.id, 'authorize')).toThrow('source owner')
  expect(() => codeJobAction(outsider, job.id, 'authorize')).toThrow('unavailable')
  expect(codeJobs(member, space).find((item: any) => item.id === job.id).state).toBe('waiting_permission')

  expect(codeJobAction(owner, job.id, 'authorize')).toEqual({ state: 'queued' })
  const claim = claimCodeJob(owner, device) as any
  expect(activeCodeJob(owner, device, claim)).toEqual({ active: true })
  expect(activeCodeJob(owner, id(), claim)).toEqual({ active: false })
  expect(claim).toMatchObject({ id: job.id, source: source.id,
    root: '/Users/owner/Maple', repository: 'zubair-io/Maple', brief: input.brief })
  expect(claimCodeJob(owner, device)).toBeNull()
  expect(JSON.stringify(codeJobs(member, space))).not.toContain('/Users/owner')

  const receipt = { id: claim.id, generation: claim.generation, lease: claim.lease,
    outcome: 'prepared', detail: 'Isolated worktree created; verification remains' }
  expect(() => codeJobReceipt(owner, id(), receipt)).toThrow('lease changed')
  expect(codeJobReceipt(owner, device, receipt)).toEqual({ accepted: true, state: 'verifying' })
  expect(codeJobReceipt(owner, device, receipt)).toEqual({ accepted: true, state: 'verifying' })
  expect(() => codeJobReceipt(owner, device, { ...receipt, detail: 'Changed' })).toThrow('changed')
  expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('verifying')
  expect(() => codingHost.invoke(member, space, 2, 'coding', 'request',
    { source: source.id, brief: 'Changed request' }, operation)).toThrow('Operation ID')
})

test('stopping and source revocation fence a claimed device receipt', () => {
  const { owner, member, device, space, source } = fixture()
  const create = () => codingHost.invoke(member, space, 2, 'coding', 'request',
    { source: source.id, brief: 'Inspect the test failure' }, id()) as any
  const first = create()
  codeJobAction(owner, first.id, 'authorize')
  const claimed = claimCodeJob(owner, device) as any
  codeJobAction(member, first.id, 'stop')
  expect(activeCodeJob(owner, device, claimed)).toEqual({ active: false })
  expect(() => codeJobReceipt(owner, device, { id: claimed.id,
    generation: claimed.generation, lease: claimed.lease,
    outcome: 'prepared', detail: 'Done' })).toThrow('lease changed')
  expect(one('SELECT state FROM code_jobs WHERE id=?', first.id).state).toBe('stopped')

  const second = create()
  codeJobAction(owner, second.id, 'authorize')
  const late = claimCodeJob(owner, device) as any
  revokeCodeSource(owner, source.id)
  expect(() => codeJobReceipt(owner, device, { id: late.id,
    generation: late.generation, lease: late.lease,
    outcome: 'prepared', detail: 'Done' })).toThrow('lease changed')
  expect(one('SELECT state FROM code_jobs WHERE id=?', second.id).state).toBe('stopped')
})

test('membership, Space epoch, grant and device changes prevent a claim', () => {
  for (const change of ['member', 'epoch', 'grant', 'device']) {
    const { owner, member, device, space, source } = fixture()
    const job = codingHost.invoke(member, space, 2, 'coding', 'request',
      { source: source.id, brief: 'Check a repository' }, id()) as any
    codeJobAction(owner, job.id, 'authorize')
    if (change === 'member') run('DELETE FROM members WHERE space=? AND person=?', space, member)
    if (change === 'epoch') run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', space)
    if (change === 'grant') run("DELETE FROM plugin_grants WHERE space=? AND plugin='coding' AND command='request'", space)
    if (change === 'device') run('UPDATE agent_devices SET revoked=? WHERE id=?', Date.now(), device)
    expect(claimCodeJob(owner, device)).toBeNull()
    expect(one('SELECT state FROM code_jobs WHERE id=?', job.id).state).toBe('stopped')
  }
})

test('an expired claim becomes visible, fences its receipt and needs a new authorization', () => {
  const { owner, member, device, space, source } = fixture()
  const job = codingHost.invoke(member, space, 2, 'coding', 'request',
    { source: source.id, brief: 'Check one test' }, id()) as any
  codeJobAction(owner, job.id, 'authorize')
  const old = claimCodeJob(owner, device) as any
  run('UPDATE code_jobs SET deadline=? WHERE id=?', Date.now() - 1, job.id)
  expect(codeJobs(member, space).find((item: any) => item.id === job.id).state)
    .toBe('waiting_device')
  expect(() => codeJobReceipt(owner, device, { id: old.id,
    generation: old.generation, lease: old.lease,
    outcome: 'prepared', detail: 'Late' })).toThrow('lease changed')
  expect(claimCodeJob(owner, device)).toBeNull()
  codeJobAction(owner, job.id, 'authorize')
  const next = claimCodeJob(owner, device) as any
  expect(next.generation).toBeGreaterThan(old.generation)
  expect(next.lease).not.toBe(old.lease)
})

test('a grant revoked after a claim prevents its result from being accepted', () => {
  const { owner, member, device, space, source } = fixture()
  const job = codingHost.invoke(member, space, 2, 'coding', 'request',
    { source: source.id, brief: 'Inspect one file' }, id()) as any
  codeJobAction(owner, job.id, 'authorize')
  const claim = claimCodeJob(owner, device) as any
  codingHost.setGrant(owner, space, 2, 'coding', [])
  expect(() => codeJobReceipt(owner, device, { id: claim.id,
    generation: claim.generation, lease: claim.lease,
    outcome: 'prepared', detail: 'Unverified' })).toThrow()
  expect(codeJobs(owner, space).find((item: any) => item.id === job.id).state).toBe('stopped')
})

test('a signed Mac proof binds a coding claim and receipt to its device', async () => {
  const { owner, member, device, space, source, keys } = fixture()
  const job = codingHost.invoke(member, space, 2, 'coding', 'request',
    { source: source.id, brief: 'Prepare an isolated worktree' }, id()) as any
  codeJobAction(owner, job.id, 'authorize')
  function proof(path: string, payload: unknown) {
    const body = payload === null ? new Uint8Array() :
      new TextEncoder().encode(JSON.stringify(payload))
    const time = String(Date.now())
    const nonce = randomBytes(32).toString('base64url')
    const signature = sign('sha256', Buffer.from(deviceMessage('POST', path, time, nonce, body)),
      keys.privateKey).toString('base64url')
    return new Request(origin + path, { method: 'POST', body: body.length ? body : undefined,
      headers: { 'X-JM-Device': device, 'X-JM-Time': time,
        'X-JM-Nonce': nonce, 'X-JM-Signature': signature } })
  }
  const claimProof = await authenticateAgentDevice(proof('/device/code-next', null),
    '/device/code-next')
  const claim = claimCodeJob(claimProof.person, claimProof.device) as any
  expect(claim.id).toBe(job.id)
  const check = { id: claim.id, generation: claim.generation, lease: claim.lease }
  const checkProof = await authenticateAgentDevice(proof('/device/code-check', check),
    '/device/code-check')
  expect(activeCodeJob(checkProof.person, checkProof.device, check)).toEqual({ active: true })
  const receipt = { ...check, outcome: 'prepared', detail: 'Sandbox source HEAD checked' }
  const receiptProof = await authenticateAgentDevice(proof('/device/code-receipt', receipt),
    '/device/code-receipt')
  expect(codeJobReceipt(receiptProof.person, receiptProof.device, receipt))
    .toEqual({ accepted: true, state: 'verifying' })
})
