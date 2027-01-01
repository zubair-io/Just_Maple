import { expect, test } from 'bun:test'
import './home'
const { id, one, run } = await import('../../src/server/store')
const { command, invalidate } = await import('../../src/server/api')
const { connect } = await import('../../src/server/providers')
const { execute } = await import('../../src/server/inference')

test('Claude catalog and answer use its supported compatibility fields', async () => {
  const owner = id()
  run('INSERT INTO people VALUES(?,?,1,NULL)', owner, owner)
  const original = globalThis.fetch
  const requests: { url: string; headers: Record<string, string>; body?: any }[] = []
  globalThis.fetch = (async (url: any, init: any) => {
    requests.push({ url: String(url), headers: init.headers, body: init.body && JSON.parse(init.body) })
    return String(url).endsWith('/models')
      ? Response.json({ data: [{ id: 'claude-test' }] })
      : Response.json({ usage: { prompt_tokens: 20, completion_tokens: 3 }, choices: [{ message: { content: 'Hello.' }, finish_reason: 'stop' }] })
  }) as typeof fetch
  try {
    const result = await connect(owner, owner, {
      key: id(), endpoint: 'https://api.anthropic.com/v1/', credential: 'test-key',
    }, () => invalidate(owner))
    expect(result.models).toEqual(['claude-test'])
    command(owner, { key: id(), scope: owner, action: 'allowance', limit: 100000 })
    command(owner, { key: id(), scope: owner, action: 'model', model: 'claude-test' })
    const job = command(owner, { key: id(), scope: owner, action: 'ask', text: 'Say hello' }).job
    await execute(job, 1)
    expect(one('SELECT state FROM jobs WHERE id=?', job).state).toBe('ready')
    expect(requests.map((r) => r.url)).toEqual([
      'https://api.anthropic.com/v1/models', 'https://api.anthropic.com/v1/chat/completions',
    ])
    for (const request of requests) {
      expect(request.headers.Authorization).toBe('Bearer test-key')
      expect(request.headers['anthropic-version']).toBe('2026-10-21')
    }
    expect(requests[1].body.temperature).toBeUndefined()
    expect(requests[1].body.reasoning_effort).toBeUndefined()
    expect(requests[1].body.response_format).toBeUndefined()
  } finally {
    globalThis.fetch = original
  }
})
