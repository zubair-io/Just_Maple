import { allowedRequest, currentDevice } from './drafts'
type SpaceRef = { id: string; name: string; epoch: number }
type Choice = { slot: 'source' | 'target'; options: SpaceRef[]; source?: SpaceRef }
export type PendingChoice = { key: string; choice: Choice; text: string }
class Rejected extends Error {
  constructor(
    message: string,
    public choice?: Choice,
    public status?: number,
  ) {
    super(message)
  }
}
export function selectSpace(item: PendingChoice, index: number) {
  const raw = sessionStorage.getItem(item.key)
  if (!raw) return
  const { waiting, ...request } = JSON.parse(raw)
  if (!waiting || JSON.stringify(waiting) !== JSON.stringify(item.choice)) return
  if (index < 0) {
    sessionStorage.removeItem(item.key)
    return
  }
  const selected = waiting.options[index]
  if (!selected) return
  request.bindings = { ...request.bindings, [waiting.slot]: { ...selected, source: waiting.source } }
  sessionStorage.setItem(item.key, JSON.stringify(request))
}

export async function api(path: string, body: unknown = {}, timeoutMs?: number) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (timeoutMs) timer = setTimeout(() => controller.abort(), timeoutMs)
    const res = await fetch('/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const result = await res.json()
    if (!res.ok) throw new Rejected(result.error || 'Request failed', result.choice, res.status)
    return result
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The request timed out. Check the connection and try again.')
    throw error
  } finally {
    if (timer) clearTimeout(timer)
  }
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
  page?: { id: string; head: number },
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
    page: page ? { id: page.id, head: page.head } : undefined,
    draftKey,
    epoch: here.epoch,
    readerEpoch: reader ? state.sections.find((s: any) => s.id === reader)?.epoch : undefined,
  }
  sessionStorage.setItem(queueKey, JSON.stringify(request))
}
export async function deliverPending(
  key: string,
  state: any,
): Promise<{ sent?: boolean; error?: string; restore?: any; pending?: PendingChoice } | undefined> {
  const raw = sessionStorage.getItem(key)
  if (!raw || sending.has(key)) return
  sending.add(key)
  try {
    const request = JSON.parse(raw)
    if (!allowedRequest(request, state)) {
      sessionStorage.removeItem(key)
      return { error: 'Access changed. Check the conversation before sending again.' }
    }
    // A reload may redisplay a decision, but must never turn it into a dispatch.
    if (request.waiting) return { pending: { key, choice: request.waiting, text: request.text } }
    await api('command', request)
    sessionStorage.removeItem(key)
    return { sent: true }
  } catch (e) {
    if (e instanceof Rejected && e.choice && sessionStorage.getItem(key) === raw) {
      const request = JSON.parse(raw)
      try {
        sessionStorage.setItem(key, JSON.stringify({ ...request, waiting: e.choice }))
        return { pending: { key, choice: e.choice, text: request.text } }
      } catch {
        sessionStorage.removeItem(key)
        return { error: 'Could not save your choice. Check browser storage.', restore: request }
      }
    }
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
