import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { DefaultLogger, Runtime } from '@temporalio/worker'
import { preflight, replay } from '../../src/worker/replay.mjs'

Runtime.install({ logger: new DefaultLogger('ERROR') })
const path = (name) => fileURLToPath(new URL(name, import.meta.url))
const candidate = path('../../src/worker/workflows.cjs')
const samples = []
for (const [name, type, last, calls] of [
  ['once', 'request', 'WORKFLOW_EXECUTION_COMPLETED', ['perform']],
  ['open', 'request', 'TIMER_STARTED', ['perform']],
  ['resumed', 'request', 'WORKFLOW_EXECUTION_COMPLETED', ['perform', 'perform']],
  ['estimate', 'settleEstimate', 'WORKFLOW_EXECUTION_COMPLETED', ['estimate']],
]) {
  const history = JSON.parse(await readFile(path('histories/' + name + '.json'), 'utf8'))
  const { events } = history
  assert.equal(events[0].workflowExecutionStartedEventAttributes.workflowType.name, type)
  assert.equal(events.at(-1).eventType, 'EVENT_TYPE_' + last)
  assert.deepEqual(
    events.flatMap((e) => e.activityTaskScheduledEventAttributes?.activityType.name || []),
    calls,
  )
  samples.push({ history, workflowId: name })
}
assert.equal(await replay(candidate, samples), samples.length)
console.log('Replayed initial, pending timer, resumed and settlement histories.')
// The pre-timer worker must reject a timer history, even before the timer fires.
await assert.rejects(replay(path('once.cjs'), [samples[1]]), /incompatible/)
const queue = 'jm-' + crypto.randomUUID()
const client = {
  workflow: {
    async *list({ query }) {
      assert.equal(query, "TaskQueue = '" + queue + "' AND ExecutionStatus = 'Running'")
      yield { workflowId: 'review', runId: 'old' }
    },
    getHandle(id, run) {
      assert.equal(id, 'review')
      assert.equal(run, 'old')
      return {
        async fetchHistory() {
          throw Error('missing history')
        },
      }
    },
  },
}
await assert.rejects(preflight(client, queue, candidate), /missing history/)
await assert.rejects(preflight(client, "bad'queue", candidate), /Invalid worker queue/)
console.log('Rejected incompatible rollback, missing history and invalid queue.')
