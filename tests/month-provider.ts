// Local fixture only. Record the synthetic model inputs before dispatch.
// A deterministic review pins the meaning of "second" for the live follow-up.
import { appendFileSync } from 'node:fs'
const dir = process.env.JM_DATA
if (!dir?.startsWith(process.cwd() + '/.local/trial.')) throw Error('Disposable trial required')
const original = globalThis.fetch
const base = 'http://127.0.0.1:11434/v1'
globalThis.fetch = (async (url: any, init: any) => {
  if (url === base + '/models') {
    const list: any = await (await original(url, init)).json()
    return Response.json({ ...list, data: [...list.data, { id: 'fixture-review' }] })
  }
  if (url === base + '/chat/completions') {
    const request = JSON.parse(init.body)
    appendFileSync(dir + '/inputs.jsonl', JSON.stringify(request) + '\n', { mode: 0o600 })
    if (request.model === 'fixture-review')
      return Response.json({
        usage: { prompt_tokens: 80, completion_tokens: 25 },
        choices: [
          {
            message: {
              content: JSON.stringify({
                findings: [
                  { quote: 'Save each draft.', item: 'Verify saving while offline.' },
                  { quote: 'Preserve the original title.', item: 'Check the title after reopening.' },
                ],
              }),
            },
          },
        ],
      })
  }
  return original(url, init)
}) as typeof fetch
