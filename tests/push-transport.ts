// Only the disposable server may simulate a push service. No external relay.
import { writeFileSync } from 'node:fs'
const dir = process.env.JM_DATA
if (!dir?.startsWith(process.cwd() + '/.local/trial.')) throw Error('Disposable trial required')
process.env.JM_PUSH_CONTACT = 'mailto:preview@example.invalid'
const original = globalThis.fetch
globalThis.fetch = (async (url: any, init: any) => {
  if (String(url).startsWith('https://')) {
    if (
      url !== 'https://fcm.googleapis.com/fcm/send/test-only' ||
      init.redirect !== 'error' ||
      init.method !== 'POST'
    )
      throw Error('Unexpected endpoint')
    const headers = new Headers(init.headers)
    if (
      !headers.has('authorization') ||
      headers.get('content-encoding') !== 'aes128gcm' ||
      init.body.byteLength <= 36
    )
      throw Error('Expected encrypted delivery')
    writeFileSync(dir + '/push-sent', '')
    return new Response(null, { status: 201 })
  }
  return original(url, init)
}) as typeof fetch
