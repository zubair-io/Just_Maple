// Only the main personal composer survives a closed tab. The wrapping key
// arrives with the authenticated session and is never put in browser storage.
const prefix = 'jm:personal:'
const bytes = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
function encode(data: Uint8Array) {
  let raw = ''
  for (let i = 0; i < data.length; i += 8192) raw += String.fromCharCode(...data.subarray(i, i + 8192))
  return btoa(raw)
}
export function currentDevice(state: any): string | undefined {
  return state?.devices?.find((d: any) => d.current)?.handle
}
export class PersonalDraft {
  private revision = 0
  private readonly key: Promise<CryptoKey>
  private readonly slot: string
  constructor(device: string, key: string) {
    this.slot = prefix + device
    this.key = crypto.subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['encrypt', 'decrypt'])
  }
  async read() {
    const value = localStorage.getItem(this.slot)
    if (!value) return ''
    const data = bytes(value)
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: data.slice(0, 12) },
      await this.key,
      data.slice(12),
    )
    return new TextDecoder().decode(plain)
  }
  async write(text: string) {
    const token = ++this.revision
    if (!text) {
      localStorage.removeItem(this.slot)
      return
    }
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      await this.key,
      new TextEncoder().encode(text),
    )
    if (token !== this.revision) return
    const packet = new Uint8Array(12 + sealed.byteLength)
    packet.set(iv)
    packet.set(new Uint8Array(sealed), 12)
    localStorage.setItem(this.slot, encode(packet))
  }
  clear() {
    this.revision++
    // Denied storage must not prevent the in-memory session from being revoked.
    try {
      localStorage.removeItem(this.slot)
    } catch {}
  }
}

export function allowedRequest(request: any, state: any) {
  if (!state?.person || request.person !== state.person.id || request.device !== currentDevice(state))
    return false
  const scope = state.sections?.find((s: any) => s.id === request.scope)
  if (!scope || scope.archived || scope.role === 'viewer') return false
  if (scope.id !== state.person.id && scope.epoch !== request.epoch) return false
  const valid = (ref: any) =>
    !ref ||
    state.sections.some(
      (s: any) => s.id === ref.id && !s.archived && s.name === ref.name && s.epoch === ref.epoch,
    )
  if (
    !valid(request.bindings?.source) ||
    !valid(request.bindings?.target) ||
    !valid(request.bindings?.target?.source) ||
    !valid(request.waiting?.source) ||
    request.waiting?.options.some((s: any) => !valid(s))
  )
    return false
  if (!request.reader) return true
  const reader = state.sections.find((s: any) => s.id === request.reader)
  return reader && !reader.archived && reader.epoch === request.readerEpoch
}

export function purgeChanged(drafts: Record<string, string>, old: any[], now: any[]) {
  const changed = new Set<string>()
  for (const space of old) {
    const next = now.find((s) => s.id === space.id)
    if (next && next.role === space.role && next.epoch === space.epoch && next.archived === space.archived)
      continue
    changed.add(space.id)
    for (const key of Object.keys(drafts))
      if (key === space.id || key.startsWith('private:' + space.id + ':')) delete drafts[key]
  }
  return changed
}
