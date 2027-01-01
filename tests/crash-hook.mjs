// Loaded only in the disposable trial worker. Pause the real transport at an
// observed boundary so the launcher can kill exactly the intended child.
import { WorkflowClient } from '@temporalio/client'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const { JM_DATA: dir, JM_CRASH: phase } = process.env
assert.ok(dir.startsWith(process.cwd() + '/.local/trial.'))
const transport = globalThis.fetch
let armed = true
async function interrupt() {
  armed = false
  const api = phase.startsWith('api-')
  writeFileSync(dir + (api ? '/restart' : '/replace-worker'), phase, { flag: 'wx' })
  while (!existsSync(dir + '/restarted')) await delay(25)
  throw Error('Trial dropped the interrupted exchange')
}
// Drop the successful start acknowledgment before the dispatcher sees it.
// An activity can race the start response, so withhold it until Bun is back.
if (phase === 'api-started') {
  const start = WorkflowClient.prototype.start
  WorkflowClient.prototype.start = async function (...args) {
    const handle = await start.apply(this, args)
    if (armed && args[0] === 'request') await interrupt()
    return handle
  }
}
globalThis.fetch = async (url, options) => {
  const run = String(url).endsWith('/internal/run')
  if (run && phase === 'api-started') {
    while (!existsSync(dir + '/restarted')) await delay(25)
  }
  if (armed && run && phase === 'worker-before') await interrupt()
  const response = await transport(url, options)
  if (armed && response.ok) {
    if (
      phase === 'api-queued' &&
      String(url).endsWith('/internal/dispatch') &&
      (await response.clone().json()).job
    )
      await interrupt()
    if (run && phase === 'worker-after') await interrupt()
  }
  return response
}
