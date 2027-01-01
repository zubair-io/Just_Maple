// Use only synthetic IDs and a fresh queue on the development Temporal instance.
import assert from 'node:assert/strict'
import { writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { Client, Connection } from '@temporalio/client'
import { NativeConnection, Worker, Runtime, DefaultLogger } from '@temporalio/worker'
import { historyToJSON } from '@temporalio/common/lib/proto-utils'
import { preflight } from '../../src/worker/replay.mjs'

Runtime.install({ logger: new DefaultLogger('ERROR') })
const path = (name) => fileURLToPath(new URL(name, import.meta.url))
const queue = 'jm-' + crypto.randomUUID()
const address = '127.0.0.1:17233'
const client = new Client({ connection: await Connection.connect({ address }) })
const connection = await NativeConnection.connect({ address })
const candidate = path('../../src/worker/workflows.cjs')
const once = path('once.cjs')
const log = []
async function start(workflowsPath, version) {
  const worker = await Worker.create({
    connection,
    identity: 'fixture-' + version,
    taskQueue: queue,
    workflowsPath,
    activities: {
      async perform(id, generation) {
        log.push([version, id, generation])
        if (version === 'defer') return 'wait'
      },
      async estimate(attempt) {
        log.push([version, attempt])
      },
    },
  })
  const run = worker.run()
  return async () => {
    worker.shutdown()
    await run
  }
}
const launch = (type, id, ...args) =>
  client.workflow.start(type, {
    workflowId: queue + '-' + id,
    taskQueue: queue,
    args: [id, ...args],
    workflowExecutionTimeout: '80 seconds',
  })
async function capture(name, handle) {
  const history = await handle.fetchHistory()
  const clean = JSON.parse(historyToJSON(history), (key, value) => (key === 'identity' ? 'synthetic' : value))
  assert.doesNotMatch(JSON.stringify(clean), /\d+@|\.localdomain|\/Users\//)
  const events = clean.events.map((event) => JSON.stringify(event))
  const dir = '.local/upgrade'
  await mkdir(dir, { recursive: true })
  await writeFile(dir + '/' + name + '.json', '{"events":[\n' + events.join(',\n') + '\n]}\n')
  console.log(name, events.length, 'events')
}
let stop
try {
  assert.equal(await preflight(client, queue, candidate), 0)
  const early = await launch('request', 'early', 1)
  assert.equal(await preflight(client, queue, candidate), 1)
  stop = await start(once, 'once')

  await early.result()
  await capture('once', early)
  await stop()
  stop = await start(path('defer.cjs'), 'defer')
  const handle = await launch('request', 'review', 3)
  for (let i = 0; i < 80; i++) {
    if ((await handle.fetchHistory()).events.some((e) => e.timerStartedEventAttributes)) break
    await delay(20)
  }
  assert.ok((await handle.fetchHistory()).events.some((e) => e.timerStartedEventAttributes))
  await stop()
  stop = null
  await capture('open', handle)
  assert.equal((await handle.describe()).status.name, 'RUNNING')
  await assert.rejects(preflight(client, queue, once), /incompatible/)
  console.log('Incompatible rollback rejected before polling')
  assert.equal(await preflight(client, queue, candidate), 1)
  stop = await start(candidate, 'candidate')
  await handle.result()
  await capture('resumed', handle)
  const estimate = await launch('settleEstimate', 'usage')
  await estimate.result()
  await capture('estimate', estimate)
  assert.deepEqual(log, [
    ['once', 'early', 1],
    ['defer', 'review', 3],
    ['candidate', 'review', 3],
    ['candidate', 'usage'],
  ])
  console.log(
    'PASS: pending review resumed with original generation and one new activity. Usage settled once.',
  )
} finally {
  await stop?.()
  await connection.close()
  await client.connection.close()
}
