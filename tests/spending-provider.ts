// Disposable trial only. Two real calls, then a scripted response without
// usage. Advance only the test server's clock when the browser asks.
import { existsSync } from 'node:fs'
const dir = process.env.JM_DATA
if (!dir?.startsWith(process.cwd() + '/.local/trial.')) throw Error('Disposable trial required')
const original = globalThis.fetch,
  now = Date.now
Date.now = () => now() + (existsSync(dir + '/advance') ? 901000 : 0)
globalThis.fetch = (async (url: any, init: any) => {
  if (url === 'http://127.0.0.1:11434/v1/chat/completions' && existsSync(dir + '/no-usage')) {
    return Response.json({ choices: [{ message: { content: 'Receipt pending fixture' } }] })
  }
  return original(url, init)
}) as typeof fetch
