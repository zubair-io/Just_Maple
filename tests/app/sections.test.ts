import { test, expect } from 'bun:test'
import './home'
const { id, run, one, hash, documentHeads } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const { execute } = await import('../../src/server/inference')
const actor = id()
run('INSERT INTO people VALUES(?,?,1,?)', actor, 'Reader', 'fixture')
function call(scope: string, action: string, props: any = {}): any {
  return command(actor, { scope, action, key: id(), ...props })
}
const space = call(actor, 'create', { name: 'Archive' }).id
call(space, 'model', { model: 'fixture' })
const body = Array.from(
  { length: 420 },
  (_, i) => '## Requirement ' + i + ' 🌳\n\nMembers can open the shared notebook and identify the author.\n\n',
).join('')
const doc = call(space, 'save', { base: 0, title: 'Requirements', body }).id
const job = (key: string) => one('SELECT * FROM jobs WHERE id=?', key)
async function trial(fn: (key: string, seen: string[], instructions: string[], formats: unknown[]) => Promise<void>) {
  const instructions: string[] = []
  const formats: unknown[] = []
  const old = globalThis.fetch,
    seen: string[] = []
  globalThis.fetch = (async (_: unknown, init: any) => {
    const request = JSON.parse(init.body)
    instructions.push(request.messages[0].content)
    formats.push(request.response_format)
    const input = JSON.parse(request.messages[1].content)
    const text = input.documents[0].body
    seen.push(text)
    const quote = text.match(/Requirement \d+ 🌳/)?.[0] || text.trim().slice(0, 18)
    const content = JSON.stringify({
      findings: [{ quote, item: 'Verify ' + quote }],
    })
    return Response.json({
      usage: { prompt_tokens: 91, completion_tokens: 9 },
      choices: [{ message: { content } }],
    })
  }) as any
  try {
    await fn(call(actor, 'ask', { text: 'Review Archive requirements' }).job, seen, instructions, formats)
  } finally {
    globalThis.fetch = old
  }
}
test('large review checkpoints across dispatches and accounts for every byte once', async () => {
  await trial(async (key, seen, instructions, formats) => {
    await execute(key, 1)
    expect(instructions[0]).toContain('single highest-risk missing test for this section')
    expect(instructions[0]).not.toContain('each distinct testable requirement')
    expect(job(key).state).toBe('queued')
    expect(job(key).findings).toBeNull()
    await execute(key, 1)
    expect(seen.length).toBe(1)
    for (let i = 0; i < 200 && job(key).state === 'queued'; i++) await execute(key, job(key).generation)
    const done = job(key)
    expect(done.state).toBe('ready')
    expect(one('SELECT 1 FROM review_parts WHERE job=?', key)).toBeNull()
    expect(seen.join('')).toBe(body)
    expect(formats.every((format) => format === undefined)).toBe(true)
    expect(seen.every((s) => Buffer.byteLength(JSON.stringify(s)) - 2 <= 400)).toBe(true)
    const usage = JSON.parse(done.usage)
    expect(usage.input).toBe(seen.length * 91)
    expect(usage.output).toBe(seen.length * 9)
    expect(usage.coverage.length).toBe(seen.length)
    expect(usage.coverage.at(-1).end).toBe(Buffer.byteLength(body))
    for (const [i, f] of JSON.parse(done.findings).entries()) {
      expect(f.anchor).toBe(i + 1)
      expect(f.digest).toBe(hash(body))
      expect(Buffer.from(body).subarray(f.start, f.end).toString()).toBe(f.quote)
    }
  })
})
test('an invalid model quote is charged and retried once without losing review coverage', async () => {
  const old = globalThis.fetch
  let valid = false
  globalThis.fetch = (async (_: unknown, init: any) => {
    const input = JSON.parse(JSON.parse(init.body).messages[1].content)
    const quote = valid ? input.documents[0].body.match(/Requirement \d+ 🌳/)?.[0] : 'not in the document'
    return Response.json({
      usage: { prompt_tokens: 91, completion_tokens: 9 },
      choices: [
        {
          message: {
            content: JSON.stringify({
              findings: [{ quote, item: 'Check author access' }],
            }),
          },
        },
      ],
    })
  }) as any
  try {
    const key = call(actor, 'ask', { text: 'Review Archive requirements' }).job
    await execute(key, 1)
    expect(job(key).state).toBe('queued')
    expect(job(key).generation).toBe(2)
    expect(one('SELECT COUNT(*) n FROM review_parts WHERE job=?', key).n).toBe(0)
    expect(one('SELECT actual,slot FROM calls WHERE job=?', key)).toEqual({
      actual: 100,
      slot: null,
    })
    valid = true
    await execute(key, 2)
    expect(job(key).state).toBe('queued')
    expect(one('SELECT COUNT(*) n FROM review_parts WHERE job=?', key).n).toBe(1)

    valid = false
    const failed = call(actor, 'ask', {
      text: 'Review Archive requirements',
    }).job
    await execute(failed, 1)
    await execute(failed, 2)
    expect(job(failed).state).toBe('blocked')
    expect(job(failed).detail).toContain('two invalid review sections')
    expect(one('SELECT COUNT(*) n FROM calls WHERE job=?', failed).n).toBe(2)
  } finally {
    globalThis.fetch = old
  }
})
test('a confident final with no review evidence retries once, then blocks without an effect', async () => {
  const destination = call(actor, 'create', { name: 'Checklist target' }).id
  const key = call(actor, 'ask', {
    text: 'Review Archive requirements and copy the missing tests to Checklist target',
  }).job
  expect(job(key).target).toBe(destination)
  const old = globalThis.fetch
  globalThis.fetch = (async () => Response.json({
    usage: { prompt_tokens: 20, completion_tokens: 8 },
    choices: [{ message: { content: 'Done. The checklist is complete.' }, finish_reason: 'stop' }],
  })) as typeof fetch
  try {
    await execute(key, 1)
    expect(job(key).state).toBe('queued')
    expect(job(key).generation).toBe(2)
    await execute(key, 2)
    expect(job(key).state).toBe('blocked')
    expect(job(key).detail).toContain('two invalid review sections')
    expect(job(key).receipt).toBeNull()
    expect(job(key).findings).toBeNull()
    expect(documentHeads(destination)).toEqual([])
    expect(one('SELECT 1 FROM checklist_checks WHERE job=?', key)).toBeNull()
    expect(one('SELECT COUNT(*) n FROM calls WHERE job=?', key).n).toBe(2)
  } finally {
    globalThis.fetch = old
  }
})
test('model changes keep verified sections and fence the previous dispatch', async () => {
  await trial(async (key, seen) => {
    await execute(key, 1)
    const previous = job(key).generation
    call(space, 'model', { model: 'replacement' })
    expect(job(key).state).toBe('queued')
    await execute(key, previous)
    expect(seen.length).toBe(1)
    for (let i = 0; i < 200 && job(key).state === 'queued'; i++) await execute(key, job(key).generation)
    expect(job(key).state).toBe('ready')
    expect(seen.join('')).toBe(body)
    const usage = JSON.parse(job(key).usage)
    expect(usage.byModel).toEqual([
      { model: 'fixture', sections: 1, input: 91, output: 9 },
      {
        model: 'replacement',
        sections: seen.length - 1,
        input: 91 * (seen.length - 1),
        output: 9 * (seen.length - 1),
      },
    ])
    call(space, 'model', { model: 'fixture' })
    expect(job(key).state).toBe('ready')
  })
})
test('changing a model never renews stale permissions', async () => {
  await trial(async (key, seen) => {
    run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', space)
    call(space, 'model', { model: 'next' })
    expect(job(key).state).toBe('blocked')
    await execute(key, job(key).generation)
    expect(seen).toHaveLength(0)
    call(space, 'model', { model: 'fixture' })
  })
})
test('stop discards partial quotations and fences the next generation', async () => {
  await trial(async (key, seen) => {
    await execute(key, 1)
    const generation = job(key).generation
    call(actor, 'stop', { id: key, generation })
    await execute(key, generation)
    expect(job(key).state).toBe('cancelled')
    expect(one('SELECT 1 FROM review_parts WHERE job=?', key)).toBeNull()
    expect(seen).toHaveLength(1)
  })
})
test('corrupt checkpoint cannot become evidence or trigger a new call', async () => {
  await trial(async (key, seen) => {
    await execute(key, 1)
    run("UPDATE review_parts SET evidence=json_set(evidence,'$[0].start',-1) WHERE job=?", key)
    await execute(key, job(key).generation)
    expect(job(key).state).toBe('blocked')
    expect(job(key).findings).toBeNull()
    expect(seen).toHaveLength(1)
  })
})
test('revision changes stop a partial review before dispatching the next section', async () => {
  await trial(async (key, seen) => {
    await execute(key, 1)
    const base = documentHeads(space)[0].head
    call(space, 'save', { base, id: doc, body: 'Edited' })
    await execute(key, job(key).generation)
    expect(job(key).state).toBe('blocked')
    expect(job(key).findings).toBeNull()
    expect(seen).toHaveLength(1)
  })
})

test('whole-document review asks for distinct coverage without padding a short source', async () => {
  const base = documentHeads(space)[0].head
  call(space, 'save', { base, id: doc, body: 'Members may edit.' })
  await trial(async (key, seen, instructions, formats) => {
    await execute(key, 1)
    expect(instructions[0]).toContain('each distinct testable requirement')
    expect(instructions[0]).not.toContain('single highest-risk missing test for this section')
    expect(seen).toEqual(['Members may edit.'])
    expect(formats).toEqual([{ type: 'json_object' }])
    expect(JSON.parse(job(key).findings)).toHaveLength(1)
  })
})

for (const limit of [400, 500, 700, 1200, 5000])
  test(`an existing ${limit}-byte checkpoint keeps its boundaries`, async () => {
    const { planReview } = await import('../../src/server/sections')
    const j = { id: id(), actor, source: space, prompt: 'Review Archive' }
    const text = 'x'.repeat(limit) + 'tail'
    const digest = hash(text)
    const source = { id: doc, head: 1, title: 'Archive', body: text }
    const parts = [0, limit].map((start) => ({
      document: doc,
      revision: 1,
      digest,
      start,
      end: start === 0 ? limit : limit + 4,
      index: start,
      length: start === 0 ? limit : 4,
    }))
    const manifest = hash(JSON.stringify([actor, space, j.prompt, parts]))
    const quote = {
      anchor: 1,
      item: 'Verify x',
      quote: 'x',
      document: doc,
      revision: 1,
      start: 0,
      end: 1,
      digest,
    }
    run('INSERT INTO review_parts VALUES(?,?,?,?,?,?)', j.id, 0, 1, manifest, JSON.stringify([quote]), '{}')
    const resumed = planReview(j, [source])
    expect(resumed.manifest).toBe(manifest)
    expect(resumed.input.body).toBe('tail')
    expect(() => planReview(j, [{ ...source, body: text + 'edited' }])).toThrow('inputs changed')
  })
