import { Worker } from '@temporalio/worker'
import { DeterminismViolationError } from '@temporalio/workflow'

// Run the same workflow bundle against history without registering activities.
// Never print payloads, run IDs or SDK exceptions from a person's queue.
export async function replay(workflowsPath, histories) {
  let count = 0
  for await (const result of Worker.runReplayHistories({ workflowsPath }, histories)) {
    if (result.error instanceof DeterminismViolationError)
      throw Error(
        'Workflow incompatible with saved history. Drain work with the previous worker before upgrading.',
      )
    if (result.error) throw Error('Workflow replay failed. Keep the previous worker and check its version.')
    count++
  }
  return count
}

export async function preflight(client, queue, workflowsPath) {
  if (!/^jm-[a-f0-9-]{36}$/.test(queue)) throw Error('Invalid worker queue')
  const pending = []
  for await (const info of client.workflow.list({
    query: `TaskQueue = '${queue}' AND ExecutionStatus = 'Running'`,
  })) {
    pending.push({ workflowId: info.workflowId, runId: info.runId })
  }
  if (!pending.length) return 0
  async function* histories() {
    for (const { workflowId, runId } of pending) {
      const history = await client.workflow.getHandle(workflowId, runId).fetchHistory()
      yield { workflowId, history }
    }
  }
  const count = await replay(workflowsPath, histories())
  if (count !== pending.length) throw Error('Incomplete workflow replay')
  return count
}
