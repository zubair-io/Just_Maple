// Preloaded only for the disposable browser trial. Muse calls pass through.
const dir = process.env.JM_DATA
if (!dir?.startsWith(process.cwd() + '/.local/trial.')) throw Error('Disposable trial required')
const original = globalThis.fetch
const base = 'http://127.0.0.1:11434/v1'
let index = 0
globalThis.fetch = (async (url: any, init: any) => {
  if (url === base + '/models') {
    const res: any = await (await original(url, init)).json()
    return Response.json({ ...res, data: [...res.data, { id: 'scripted-first' }] })
  }
  if (url === base + '/chat/completions') {
    const request = JSON.parse(init.body)
    if (request.model === 'scripted-first') {
      const quote = JSON.parse(request.messages[1].content).documents[0].body
      if (++index === 2) {
        for (let i = 0; i < 300 && !(await Bun.file(dir + '/release').exists()); i++) await Bun.sleep(100)
      }
      const item = index === 1 ? 'Verify that a viewer cannot rename the original heading.' : 'STALE RESPONSE'
      return Response.json({
        usage: { prompt_tokens: 91, completion_tokens: 9 },
        choices: [{ message: { content: JSON.stringify({ findings: [{ quote, item }] }) } }],
      })
    }
  }
  return original(url, init)
}) as typeof fetch
export {}
