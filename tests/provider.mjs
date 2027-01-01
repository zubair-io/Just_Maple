import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

export async function trial({ a, b, nav, option, click, field, see, send }) {
  const key = 'trial-' + crypto.randomUUID()
  const received = []
  let revoked = false
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    received.push({ path: req.url, authorization: req.headers.authorization, body })
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/stall/models') res.write('{"data":')
    else if (req.url === '/v1/models' && req.headers.authorization !== 'Bearer ' + key) {
      res.statusCode = 401
      res.end('{}')
    } else if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'trial-model' }] }))
    else if (req.url === '/v1/chat/completions' && revoked) {
      res.statusCode = 401
      res.end('{}')
    } else if (req.url === '/v1/chat/completions')
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'Tokyo' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 2 },
        }),
      )
    else {
      res.statusCode = 404
      res.end('{}')
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = 'http://127.0.0.1:' + server.address().port + '/v1'
  const state = async (page) =>
    page.evaluate(
      async () =>
        await (
          await fetch('/state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
        ).json(),
    )
  const db = new DatabaseSync(process.env.JM_DATA + '/app.sqlite', { readOnly: true })
  try {
    await nav(a, 'Notebooks')
    await option(a, 'Models')
    await a.setViewportSize({ width: 393, height: 852 })
    await field(a, 'OpenAI-compatible base URL', 'http://127.0.0.1:' + server.address().port + '/stall')
    await field(a, 'API key', 'stalled-key')
    await click(a, 'Test and connect')
    await see(a, 'Model provider took too long to respond', 11000)
    assert.equal(await a.getByRole('button', { name: 'Test and connect' }).isEnabled(), true)
    await field(a, 'OpenAI-compatible base URL', address)
    await field(a, 'API key', 'rejected-key')
    await click(a, 'Test and connect')
    await see(a, 'Provider rejected the API key')
    assert.equal(await a.getByRole('button', { name: 'Test and connect' }).isEnabled(), true)
    await a.screenshot({ path: '.local/evidence/provider-rejected-phone.png' })
    await field(a, 'API key', key)
    await click(a, 'Test and connect')
    await see(a, 'trial-model')
    assert.equal((await state(a)).sections.find((s) => s.name === 'Notebooks').model, null)
    await click(a, 'trial-model')
    await see(a, 'Connected provider · trial-model')
    await a.locator('jm-provider h3').scrollIntoViewIfNeeded()
    await a.screenshot({ path: '.local/evidence/provider-connected.png' })
    await nav(b, 'Notebooks')
    await option(b, 'Models')
    await see(b, 'Connected provider · trial-model')
    assert.equal(await b.getByLabel('API key').count(), 0)
    await option(a, 'Conversation')
    await send(a, 'What is the capital of Japan? Reply with just the city name.')
    await see(a, 'Tokyo', 30000)
    assert.ok(received.some((r) => r.path === '/v1/chat/completions'))
    assert.equal(received.filter((r) => r.authorization === 'Bearer rejected-key').length, 1)
    assert.ok(received.filter((r) => r.authorization !== 'Bearer rejected-key' && r.authorization !== 'Bearer stalled-key').every((r) => r.authorization === 'Bearer ' + key))
    const reader = (await state(b)).sections.find((s) => s.name === 'Notebooks')
    assert.equal(reader.connection, null)
    for (const page of [a, b]) assert.ok(!JSON.stringify(await state(page)).includes(key))
    assert.ok(
      !Buffer.from(
        db.prepare('SELECT credential FROM provider_connections WHERE scope=?').get(reader.id).credential,
      ).includes(Buffer.from(key)),
    )
    revoked = true
    await send(a, 'Name one city in Japan in one word.')
    await see(a, 'Model provider failed (401)', 30000)
    await option(a, 'Documents')
    await a.getByText('Acceptance checklist').first().click()
    await see(a, 'Revision 1')
    await click(a, 'Close document')
    await option(a, 'Models')
    await click(a, 'Disconnect')
    await see(a, 'No model connected')
    assert.equal((await state(a)).sections.find((s) => s.name === 'Notebooks').model, null)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_connections WHERE scope=?').get(reader.id).n, 0)
    console.log(
      'Owner connected scoped endpoint, model ran, collaborator saw no key, and disconnect cleared binding',
    )
  } finally {
    db.close()
    await new Promise((resolve) => server.close(resolve))
  }
}
