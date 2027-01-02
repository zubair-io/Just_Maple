import { startAuthentication } from '@simplewebauthn/browser'
import { api } from './delivery'

export async function verifyNativeClient(encoded: string | null, handle?: string): Promise<string | null> {
  const native = handle ? undefined : JSON.parse(atob(encoded!.replaceAll('-', '+').replaceAll('_', '/')))
  const r = await api('auth/begin', { kind: handle ? 'revoke' : 'native', native, handle })
  const response = await startAuthentication({ optionsJSON: r.options })
  const result = await api('auth/finish', { key: r.key, response })
  if (handle) return null
  const callback = native.callback === 'app.justmaple.blackmaple.preview:/session'
    ? 'app.justmaple.blackmaple.preview:/session?'
    : 'app.justmaple.blackmaple:/session?'
  return callback + new URLSearchParams({ code: result.code, state: result.state })
}
