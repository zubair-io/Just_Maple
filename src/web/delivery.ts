import { allowedRequest, currentDevice } from './drafts'
class Rejected extends Error {}
export async function api(path: string, body: unknown = {}) {
  const res = await fetch('/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = await res.json()
  if (!res.ok) throw new Rejected(result.error || 'Request failed')
  return result
}

const sending = new Set<string>()
export function enqueue(
  queueKey: string,
  id: string,
  state: any,
  here: any,
  scope: string,
  reader: string | undefined,
  reply: string | undefined,
  text: string,
  draftKey: string,
) {
  const request = {
    key: id,
    person: state.person.id,
    device: currentDevice(state),
    scope,
    action: 'ask',
    reader,
    reply,
    text,
    draftKey,
    epoch: here.epoch,
    readerEpoch: reader ? state.sections.find((s: any) => s.id === reader)?.epoch : undefined,
  }
  sessionStorage.setItem(queueKey, JSON.stringify(request))
}
export async function deliverPending(
  key: string,
  state: any,
): Promise<{ sent?: boolean; error?: string; restore?: any } | undefined> {
  const raw = sessionStorage.getItem(key)
  if (!raw || sending.has(key)) return
  sending.add(key)
  try {
    const request = JSON.parse(raw)
    if (!allowedRequest(request, state)) {
      sessionStorage.removeItem(key)
      return { error: 'Access changed. Check the conversation before sending again.' }
    }
    await api('command', request)
    sessionStorage.removeItem(key)
    return { sent: true }
  } catch (e) {
    if (e instanceof Rejected || e instanceof SyntaxError) {
      sessionStorage.removeItem(key)
      return e instanceof Rejected
        ? { error: e.message, restore: JSON.parse(raw) }
        : { error: 'A stored request could not be read.' }
    }
    return {}
  } finally {
    sending.delete(key)
  }
}
