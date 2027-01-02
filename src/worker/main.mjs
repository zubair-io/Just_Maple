import { Client, Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client'
import { NativeConnection, Worker } from '@temporalio/worker'
import { preflight } from './replay.mjs'
import { Context } from '@temporalio/activity'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync, writeFileSync } from 'node:fs'
const dir = process.env.JM_DATA || '.local/home'
const { token, queue, port } = JSON.parse(readFileSync(dir + '/worker.json', 'utf8'))
const address = process.env.JM_TEMPORAL || '127.0.0.1:7233'
const client = new Client({ connection: await Connection.connect({ address }) })
async function internal(path, body = {}) {
  const r = await fetch('http://127.0.0.1:' + port + '/internal/' + path, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { authorization: 'Bearer ' + token },
  })
  if (!r.ok) throw Error('Server unavailable')
  return r.json()
}
const workflowsPath = fileURLToPath(new URL('workflows.cjs', import.meta.url))
try {
  const count = await preflight(client, queue, workflowsPath)
  if (count) console.log('Replayed active workflows before polling:', count)
} catch {
  await client.connection.close()
  throw Error(
    'Workflow upgrade check failed. Check Temporal visibility and drain with the previous compatible worker.',
  )
}
// Retain the idle poll for newly queued requests, but release it promptly
// after an activity. The server still decides which job gets the slot.
let wake
function untilDispatch() {
  return new Promise((resolve) => {
    const timer = setTimeout(resume, 700)
    function resume() {
      clearTimeout(timer)
      wake = undefined
      resolve()
    }
    wake = resume
  })
}
const worker = await Worker.create({
  connection: await NativeConnection.connect({ address }),
  taskQueue: queue,
  workflowsPath,
  activities: {
    async estimate(attempt) {
      await internal('estimate', { attempt })
    },
    async perform(id, generation) {
      const ctx = Context.current()
      const beat = setInterval(() => ctx.heartbeat(), 10000)
      try {
        const result = await internal('run', { id, generation })
        if (result.defer) return 'wait'
      } finally {
        clearInterval(beat)
        wake?.()
      }
    },
    async codeStep(id, generation) {
      const ctx = Context.current()
      const beat = setInterval(() => ctx.heartbeat(), 10000)
      try {
        const result = await internal('code-step', { id, generation })
        return result.state
      } finally {
        clearInterval(beat)
        wake?.()
      }
    },
    async codeReviewStep(id, generation) {
      const ctx = Context.current()
      const beat = setInterval(() => ctx.heartbeat(), 10000)
      try {
        const result = await internal('code-review-step', { id, generation })
        return result.state
      } finally {
        clearInterval(beat)
        wake?.()
      }
    },
  },
})
let done = false
async function dispatch() {
  let announced = false
  while (!done) {
    try {
      const { job: item, code, review, estimate } = await internal('dispatch')
      if (estimate) {
        try {
          await client.workflow.start('settleEstimate', {
            taskQueue: queue,
            workflowId: queue + '-estimate-' + estimate,
            workflowIdReusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY',
            args: [estimate],
          })
        } catch (e) {
          if (!(e instanceof WorkflowExecutionAlreadyStartedError)) console.warn('Estimate delayed')
        }
      }
      if (!announced && process.env.JM_START_ID && worker.getState() === 'RUNNING') {
        writeFileSync(dir + '/worker.ready', process.env.JM_START_ID, { mode: 0o600 })
        announced = true
      }
      if (code) {
        const workflowId = queue + '-code-' + code.id + '-' + code.generation
        try {
          await client.workflow.start('coding', {
            taskQueue: queue,
            workflowId,
            workflowIdReusePolicy: 'REJECT_DUPLICATE',
            args: [code.id, code.generation],
          })
        } catch (e) {
          if (!(e instanceof WorkflowExecutionAlreadyStartedError)) throw e
          const existing = await client.workflow.getHandle(workflowId).describe()
          if (existing.status.name !== 'RUNNING') await internal('code-closed', code)
        }
      }
      if (review) {
        const workflowId = queue + '-code-review-' + review.job + '-' + review.generation
        try {
          await client.workflow.start('codeReview', {
            taskQueue: queue, workflowId,
            workflowIdReusePolicy: 'REJECT_DUPLICATE',
            args: [review.job, review.generation],
          })
        } catch (e) {
          if (!(e instanceof WorkflowExecutionAlreadyStartedError)) throw e
          const existing = await client.workflow.getHandle(workflowId).describe()
          if (existing.status.name !== 'RUNNING')
            await internal('code-review-closed', { id: review.job, generation: review.generation })
        }
      }
      if (!item) {
        await untilDispatch()
        continue
      }
      const workflowId = queue + '-' + item.id + '-' + item.generation
      try {
        await client.workflow.start('request', {
          taskQueue: queue,
          workflowId,
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
          args: [item.id, item.generation],
        })
      } catch (e) {
        if (!(e instanceof WorkflowExecutionAlreadyStartedError)) throw e
        const existing = await client.workflow.getHandle(workflowId).describe()
        if (existing.status.name !== 'RUNNING') await internal('closed', item)
      }
    } catch {
      await delay(2000)
    }
    await untilDispatch()
  }
}
dispatch()
try {
  await worker.run()
} finally {
  done = true
  await client.connection.close()
}
