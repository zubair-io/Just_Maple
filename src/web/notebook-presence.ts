type Target = { device: string; space: string; page: string; epoch: number }

// A short-lived signal only: never persist editing state or page content.
export class NotebookPresence {
  private readonly tab = crypto.randomUUID()
  private sequence = 0
  private current?: Target
  private timer?: number

  update(target?: Target) {
    if (JSON.stringify(target) === JSON.stringify(this.current)) return
    this.stop()
    if (!target) return
    this.current = target
    this.send(true)
    this.timer = window.setInterval(() => this.send(true), 15000)
  }

  stop() {
    if (this.timer) window.clearInterval(this.timer)
    this.timer = undefined
    if (this.current) this.send(false)
    this.current = undefined
  }

  private send(editing: boolean) {
    const target = this.current
    if (!target) return
    void fetch(`/spaces/${target.space}/presence`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Maple-Device': target.device },
      keepalive: !editing,
      body: JSON.stringify({ doc: target.page, epoch: target.epoch, editing,
        tab: this.tab, sequence: ++this.sequence }),
    }).catch(() => {})
  }
}
