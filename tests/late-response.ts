// Hold one real local model response until the user has revised the request.
const dir = process.env.JM_DATA
if (!dir?.startsWith(process.cwd() + '/.local/trial.')) throw Error('Disposable trial required')
const original = globalThis.fetch
let first = true
globalThis.fetch = (async (url: any, init: any) => {
  const response = await original(url, init)
  if (first && url === 'http://127.0.0.1:11434/v1/chat/completions') {
    first = false
    if (!response.ok) throw Error('Model unavailable')
    await response.clone().json()
    await Bun.write(dir + '/held', '1')
    for (let i = 0; i < 450 && !(await Bun.file(dir + '/release').exists()); i++) await Bun.sleep(100)
  }
  return response
}) as typeof fetch
export {}
