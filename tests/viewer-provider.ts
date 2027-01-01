// Hold the first real completion until the Editor loses write access.
import { existsSync, writeFileSync } from 'node:fs'
const dir = process.env.JM_DATA
if (!dir?.startsWith(process.cwd() + '/.local/trial.')) throw Error('Disposable trial required')
const original = globalThis.fetch
let first = true
globalThis.fetch = (async (url: any, init: any) => {
  if (url !== 'http://127.0.0.1:11434/v1/chat/completions' || !first) return original(url, init)
  first = false
  const res = await original(url, init)
  if (!res.ok) throw Error('Muse unavailable')
  const data = await res.json()
  writeFileSync(dir + '/started', '')
  for (let i = 0; i < 300; i++) {
    if (existsSync(dir + '/release')) return Response.json(data)
    await Bun.sleep(100)
  }
  throw Error('Role change timed out')
}) as typeof fetch
