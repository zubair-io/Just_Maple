import { currentDevice } from './drafts'
import { api } from './delivery'

export abstract class DocumentEditor {
  abstract get here(): any
  abstract state: any
  abstract page: string
  abstract problem: string
  abstract offline: boolean
  abstract act(action: string, args: any, after: (r: any) => void): Promise<void>
  abstract attempt(fn: () => Promise<void>): Promise<void>
  abstract refreshView(): void
  doc: any = null
  clash: any = null
  receipt = ''
  private docRequest = 0
  private readonly tab = crypto.randomUUID()
  private sequence = 0
  private pulse?: { device: string; space: string; doc: string; epoch: number }
  private timer?: number

  get liveDocument() {
    return this.here?.docs?.find((d: any) => d.id === this.doc?.id)
  }
  get newer() {
    return !this.doc.historical && this.liveDocument?.head > this.doc.head
  }
  editingLabel(names: string[]) {
    return new Intl.ListFormat('en').format(names) + (names.length === 1 ? ' is' : ' are') + ' editing'
  }

  changeBody(body: string) {
    this.doc.body = body
    this.syncPresence()
  }
  private announce(editing: boolean) {
    if (!this.pulse) return
    // No document contents, no persistent outbox. Unreachable tabs expire on the server.
    void fetch('/spaces/' + this.pulse.space + '/presence', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Maple-Device': this.pulse.device },
      keepalive: !editing,
      body: JSON.stringify({
        doc: this.pulse.doc,
        epoch: this.pulse.epoch,
        editing,
        tab: this.tab,
        sequence: ++this.sequence,
      }),
    }).catch(() => {})
  }
  stopPresence() {
    clearInterval(this.timer)
    this.announce(false)
    this.pulse = undefined
  }
  syncPresence(heartbeat = false) {
    const d = this.doc
    if (
      !d?.id ||
      d.historical ||
      d.initial === d.body ||
      this.offline ||
      document.hidden ||
      !this.liveDocument ||
      this.here.archived ||
      this.here.role === 'viewer'
    ) {
      if (this.pulse) this.stopPresence()
      return
    }
    if (!this.pulse) {
      const device = currentDevice(this.state)
      if (!device) return
      this.pulse = { device, space: this.here.id, doc: d.id, epoch: this.here.epoch }
      this.timer = window.setInterval(() => this.syncPresence(true), 15000)
      this.announce(true)
    } else if (heartbeat) this.announce(true)
  }
  acceptComparison(keepText: boolean) {
    const latest = this.clash
    if (!latest || latest.head < this.liveDocument?.head) return
    this.doc = {
      ...latest,
      initial: latest.body,
      body: keepText ? this.doc.body : latest.body,
      historical: false,
    }
    this.clash = null
    this.problem = ''
    this.syncPresence()
  }
  closeDocument() {
    this.stopPresence()
    this.receipt = ''
    this.docRequest++
    this.doc = null
    this.clash = null
  }
  edit(id?: string, version?: number) {
    const request = ++this.docRequest
    const scope = this.here.id
    this.attempt(async () => {
      const d = id ? await api('doc', { id, version }) : { title: '', body: '', head: 0 }
      if (request === this.docRequest && scope === this.here?.id && this.page === 'docs') {
        this.closeDocument()
        this.doc = { ...d, initial: d.body, historical: d.version < d.head }
        this.clash = null
      }
    })
  }
  compare() {
    const doc = this.doc
    this.attempt(async () => {
      const latest = await api('doc', { id: doc.id })
      if (doc !== this.doc) return
      if (doc.historical) doc.compare = latest
      else this.clash = latest
    })
  }
  async save() {
    const doc = this.doc
    if (doc.saving) return
    doc.saving = true
    const { id, title, head, body, historical, version } = doc
    const args = historical ? { id, from: version, base: doc.compare.head } : { id, title, base: head, body }
    await this.act(historical ? 'restore' : 'save', args, (r) => {
      if (this.doc === doc) {
        if (historical) this.edit(id)
        else {
          this.closeDocument()
          this.receipt = 'Saved revision ' + r.version
        }
      }
    })
    doc.saving = false
    if (this.doc === doc && this.problem.includes('Document changed')) {
      if (historical) doc.compare = null
      else
        this.attempt(async () => {
          const current = await api('doc', { id })
          if (this.doc === doc) this.clash = current
        })
    }
    this.refreshView()
  }
}
