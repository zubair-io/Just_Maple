import { api } from './delivery'
import { currentDevice } from './drafts'

// The stream carries invalidations only. Discard old projections on every
// full sync. A partial reply is valid only for the exact base we sent.
export async function readState(base?: any) {
  const data = await api('state', base?.cursor ? { cursor: base.cursor } : {})
  if (!data.partial) return data
  if (!base?.cursor || base.person?.id !== data.person?.id || currentDevice(base) !== currentDevice(data))
    return api('state')
  const incoming = new Map(data.sections.map((s: any) => [s.id, s]))
  return { ...data, sections: base.sections.map((s: any) => incoming.get(s.id) ?? s) }
}

export class Live {
  private stream?: EventSource
  private device?: string
  private dirty = false
  private full = false
  private last = 0
  private heartbeat = 0
  constructor(
    private refresh: (delta: boolean) => Promise<void>,
    private busy: () => boolean,
  ) {
    setInterval(() => {
      if (!this.device || document.hidden) return
      if (this.stream && Date.now() - this.heartbeat > 16000) this.close()
      if (!this.stream || Date.now() - this.last >= 20000) this.request(true)
    }, 1000)
  }
  private close() {
    this.stream?.close()
    this.stream = undefined
  }
  pause() {
    this.close()
    this.device = undefined
    this.dirty = this.full = false
  }
  private request(full: boolean) {
    this.dirty = true
    this.full ||= full
    this.flush()
  }
  private flush() {
    if (!this.dirty || this.busy() || document.hidden) return
    const delta = !this.full
    this.dirty = this.full = false
    void this.refresh(delta)
  }
  sync(state: any, offline: boolean) {
    if (document.hidden) {
      this.pause()
      return
    }
    const device = currentDevice(state)
    if (device !== this.device) this.pause()
    this.device = device
    if (offline) {
      this.close()
      return
    }
    if (!device) return
    this.last = Date.now()
    if (!this.stream && state.cursor && typeof EventSource !== 'undefined') {
      this.heartbeat = Date.now()
      const source = new EventSource('/events?cursor=' + encodeURIComponent(state.cursor))
      this.stream = source
      source.onmessage = (e) => {
        if (this.stream !== source) return
        this.heartbeat = Date.now()
        if (e.data === 'alive') return
        if (e.data === 'revoked') this.close()
        this.request(e.data !== 'changed')
      }
      source.onerror = () => {
        if (this.stream === source) this.close()
      }
    }
    this.flush()
  }
}
