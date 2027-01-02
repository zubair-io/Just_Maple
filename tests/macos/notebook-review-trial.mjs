import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const catalog = await fetch('http://127.0.0.1:11434/v1/models',
  { signal: AbortSignal.timeout(5000) })
if (!catalog.ok) throw Error('Start local Ollama before the Notebook review trial')
const models = (await catalog.json()).data?.map((entry) => entry.id) ?? []
const model = process.env.JM_TEST_MODEL || models[0]
if (!models.includes(model)) throw Error('Install the selected local model before this trial')

const home = mkdtempSync(tmpdir() + '/jm-notebook-review-')
process.env.JM_DATA = home
process.env.JM_ORIGIN = 'http://localhost:4381'
const { db, id, one, run } = await import('../../src/server/store.ts')
const { command } = await import('../../src/server/api.ts')
const { createNotebook, savePage } = await import('../../src/server/notebooks.ts')
const { execute } = await import('../../src/server/inference.ts')
try {
  const person = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Trial writer')
  const space = command(person, { key: id(), scope: person, action: 'create',
    name: 'Trial writing' }).id
  command(person, { key: id(), scope: space, action: 'model', model })
  const epoch = one('SELECT epoch FROM spaces WHERE id=?', space).epoch
  const book = createNotebook(person, space, epoch, 'Pilot plan', id())
  const body = 'The invited member must be able to read the shared page and lose access after removal.'
  const page = savePage(person, space, epoch, book.id, null, 0, 'Access checks', {
    schema: 1, doc: { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: body },
    ] }] },
  }, id())
  const { job } = command(person, { key: id(), scope: space, action: 'ask',
    text: 'Review this Notebook page for missing acceptance tests.',
    page: { id: page.id, head: page.version } })
  for (let generation = 1; generation <= 3; generation++) {
    await execute(job, generation)
    if (one('SELECT state FROM jobs WHERE id=?', job).state !== 'queued') break
  }
  const result = one('SELECT state,detail,findings,usage FROM jobs WHERE id=?', job)
  if (result.state !== 'ready') throw Error('Notebook review did not finish: ' + result.detail)
  const findings = JSON.parse(result.findings)
  if (!findings?.length || findings.some((finding) =>
    finding.document !== page.id || finding.revision !== page.version ||
    !body.includes(finding.quote))) throw Error('Notebook finding lacks a verified page quote')
  const sources = JSON.parse(result.usage).sources
  if (sources.length !== 1 || sources[0].kind !== 'page' || sources[0].id !== page.id)
    throw Error('Notebook review included an unrelated source')
  process.stdout.write(`Real ${model} Notebook review passed · ${findings.length} verified finding(s)\n`)
} finally {
  db.close()
  rmSync(home, { recursive: true, force: true })
}
