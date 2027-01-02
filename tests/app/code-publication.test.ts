import { expect, test } from 'bun:test'
import './home'

const { id, one, run } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { codingHost, codeJobAction, claimCodeJob, codeJobReceipt,
  claimCodeTool, codeToolReceipt, queueCodeTool, revokeCodeSource } =
  await import('../../src/server/coding-plugin')
const { codePublication, prepareCodePublication } =
  await import('../../src/server/code-publication')

const base = 'a'.repeat(40)
const diff = 'b'.repeat(64)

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
    source: source.id, brief: 'Fix the title',
  }, id()) as any
  codeJobAction(owner, job.id, 'authorize')
  const claim = claimCodeJob(owner, device) as any
  codeJobReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'prepared',
    detail: `Isolated worktree prepared at HEAD ${base}.` })
  return { owner, member, device, space, source, job }
}

function receipt(owner: string, device: string, command: string, detail: string) {
  const claim = claimCodeTool(owner, device) as any
  expect(claim.command).toBe(command)
  codeToolReceipt(owner, device, { id: claim.id, generation: claim.generation,
    lease: claim.lease, outcome: 'success', detail })
}

function passing(owner: string, member: string, device: string, job: string) {
  queueCodeTool(member, job, id(), 'test', {})
  receipt(owner, device, 'test', JSON.stringify({ base, runner: 'bun test',
    check: 'passed', exit: 0, diff_sha256: diff, output: '1 pass' }))
  queueCodeTool(member, job, id(), 'verify', {})
  receipt(owner, device, 'verify', JSON.stringify({ base, check: 'passed',
    diff_sha256: diff, files: ['src/view.ts'], excerpt: 'diff' }))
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
