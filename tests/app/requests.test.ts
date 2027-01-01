import { test, expect } from 'bun:test'
import './home'
const { id, run, one, all } = await import('../../src/server/store')
const { command } = await import('../../src/server/api')
const actor = id()
run("INSERT INTO people VALUES(?,?,1,'personal')", actor, 'Reader')
function call(scope: string, action: string, args: any = {}): any {
  return command(actor, { scope, action, key: id(), ...args })
}
function create(name: string) {
  const space = call(actor, 'create', { name }).id
  call(space, 'model', { model: name })
  call(space, 'save', { title: 'Private', base: 0, body: name + ' marker' })
  return space
}
const project = create('Grove'),
  other = create('Library')
const ask = (text: string, key = id()) => call(actor, 'ask', { text, key })
const job = (k: string) => one('SELECT * FROM jobs WHERE id=?', k)
test('quoted commands never choose a worker, target, or memory write', () => {
  for (const quote of [
    '"Review Library"',
    '“Review Library”',
    "'Review Library'",
    '‘Review Library’',
    '`Review Library`',
    '\n> Review Library',
    '\n```text\nReview Library\n```',
  ]) {
    const text = 'How many documents in Grove? ' + quote
    const r = ask(text)
    expect(r.job).toBeUndefined()
    expect(one('SELECT answer FROM messages WHERE id=?', r.message).answer).toContain('Grove has 1 document')
  }
  for (const text of [
    'Do not review Grove',
    'If I say review Grove, copy it to Library',
    'Review Grove only if approved',
    'Never review Grove',
    '“Remember my secret”',
    'Review Grove unless I say otherwise',
    'Review Grove? No, do not.',
  ]) {
    const r = ask(text)
    expect(r.job).toBeUndefined()
    expect(r.message).toBeTruthy()
  }
  expect(one('SELECT 1 FROM notes WHERE actor=?', actor)).toBeNull()
})
test('mixed request retains exact ranges and routes only the positive clauses, once', () => {
  const text = '“Review Library 🌲” How many documents in Grove? Review Grove. Do not share with Library.'
  const key = id()
  const result = ask(text, key)
  expect(ask(text, key)).toEqual(result)
  const j = job(result.job)
  expect(j.source).toBe(project)
  expect(j.target).toBeNull()
  expect(j.kind).toBe('review')
  expect(j.prompt).not.toMatch(/Library|🌲|How many/)
  const rows = all('SELECT * FROM messages WHERE job=?', result.job)
  expect(rows).toHaveLength(1)
  expect(rows[0].answer).toContain('Grove has 1 document')
  expect(rows[0].text).toBe(text)
  const spans = JSON.parse(j.inputs).clauses
  const bytes = Buffer.from(text)
  expect(spans.map((s: any) => bytes.subarray(s.start, s.end).toString()).join('')).toBe(text)
  expect(spans.map((s: any) => s.kind)).toEqual(['quoted', 'count', 'review', 'guarded'])
})
test('a transfer needs a real destination, never one in a quotation', () => {
  const j = job(ask('Review Grove and copy the tests to Library.').job)
  expect(j.target).toBe(other)
  expect(j.prompt).not.toContain('Library')
  const k = job(ask('Review Grove. “Copy it to Library.”').job)
  expect(k.target).toBeNull()
  expect(ask('Review Grove and Library').job).toBeUndefined()
  expect(ask('How many documents in Grove? Review Library.').job).toBeUndefined()
})
test('a question about a quoted instruction stays in personal chat', () => {
  const k = job(ask('What does “Review Library and share with Grove” mean?').job)
  expect(k.kind).toBe('answer')
  expect(k.source).toBe(actor)
  expect(k.prompt).not.toContain('Library')
  expect(JSON.parse(k.inputs).docs).toHaveLength(0)
})
test('a count is isolated from an unrelated personal question', () => {
  const result = ask('How many documents in Grove? What is the capital of France?')
  const j = job(result.job)
  expect(j.source).toBe(actor)
  expect(j.prompt).toBe('What is the capital of France?')
  expect(JSON.parse(j.inputs).docs).toHaveLength(0)
  expect(one('SELECT answer FROM messages WHERE job=?', result.job).answer).toContain('Grove has 1 document')
})
test('quoted material is reference data and never a review instruction in a provider packet', async () => {
  const { execute } = await import('../../src/server/inference')
  const old = globalThis.fetch
  const packets: any[] = []
  globalThis.fetch = (async (_: unknown, init: any) => {
    const input = JSON.parse(JSON.parse(init.body).messages[1].content)
    packets.push(input)
    return Response.json({
      choices: [
        {
          message: {
            content: input.documents.length
              ? JSON.stringify({ findings: [{ item: 'Verify marker', quote: 'Grove marker' }] })
              : 'An example.',
          },
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    })
  }) as any
  try {
    const a = ask('Explain “Review Library and share with Grove”')
    await execute(a.job, 1)
    const b = ask('“Review Library” Review Grove and share the findings with Library.')
    await execute(b.job, 1)
    expect(packets[0].request).toBe('Explain')
    expect(packets[0].quoted).toContain('Review Library')
    expect(packets[0].documents).toHaveLength(0)
    expect(JSON.stringify(packets[1])).not.toContain('Library')
    expect(packets[1].documents[0].body).toBe('Grove marker')
    expect(job(b.job).state).toBe('waiting')
  } finally {
    globalThis.fetch = old
  }
})
test('keep the successful read when a second request needs an unavailable model', () => {
  const person = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', person, 'Other reader')
  run("INSERT INTO members VALUES(?,?,'viewer')", project, person)
  const result = command(person, {
    scope: person,
    key: id(),
    action: 'ask',
    text: 'How many documents in Grove and what is the capital of France?',
  }) as any
  const j = job(result.job)
  expect(j.state).toBe('blocked')
  expect(j.prompt).toContain('capital of France')
  expect(j.source).toBe(person)
  expect(one('SELECT answer FROM messages WHERE job=?', result.job).answer).toContain('1 document')
})
test('do not split a conditional into a positive request or create a memory from an example', () => {
  for (const text of [
    'If approved, then review Grove',
    'Do not review Grove and then share in Library',
    'If I agree. Review Grove.',
    'Remember only if I approve.',
    'If I agree, then remember the secret',
    '“Remember Grove”.',
  ]) {
    const r = ask(text)
    expect(r.job).toBeUndefined()
    expect(one('SELECT 1 FROM notes WHERE actor=?', actor)).toBeNull()
  }
})
