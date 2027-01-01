import assert from 'node:assert/strict'
import { createServer } from 'node:http'

export async function trial({ a, click, field, see }) {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'onboarding-model' }] }))
    else {
      res.statusCode = 404
      res.end('{}')
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await a.setViewportSize({ width: 393, height: 852 })
    await see(a, 'Catalog trial failure')
    await click(a, 'Retry model list')
    await see(a, 'This provider returned no available models.')
    await a.getByLabel('OpenAI-compatible base URL').waitFor()
    await field(a, 'OpenAI-compatible base URL', 'http://127.0.0.1:' + server.address().port + '/v1')
    await field(a, 'API key', 'disposable-key')
    await click(a, 'Test and connect')
    await a.getByRole('button', { name: 'onboarding-model' }).waitFor()
    await field(a, 'Daily token limit', '50000')
    let rejectedLimit = false
    await a.route('**/command', (route) => {
      if (!rejectedLimit && route.request().postDataJSON().action === 'allowance') {
        rejectedLimit = true
        return route.fulfill({ status: 503, json: { error: 'Allowance trial failure' } })
      }
      return route.continue()
    })
    await click(a, 'Set limit')
    await see(a, 'Allowance trial failure')
    assert.equal(await a.getByRole('button', { name: 'Set limit' }).isEnabled(), true)
    await click(a, 'Set limit')
    await see(a, 'Daily limit set to 50000 tokens.')
    assert.equal(await a.getByRole('button', { name: 'onboarding-model' }).isEnabled(), true)
    await a.getByRole('button', { name: 'onboarding-model' }).scrollIntoViewIfNeeded()
    await a.screenshot({ path: '.local/evidence/onboarding-connected-phone.png', fullPage: true })
    await click(a, 'onboarding-model')
    await a.getByText('Connect your model', { exact: true }).waitFor({ state: 'hidden' })
    const state = await a.evaluate(async () => {
      const response = await fetch('/state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      })
      return response.json()
    })
    assert.equal(state.person.modelSetupPending, false)
    assert.equal(state.sections.find((section) => section.id === state.person.id).model, 'onboarding-model')
    console.log('Phone onboarding connected a provider, saved the limit and selected its model')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}
