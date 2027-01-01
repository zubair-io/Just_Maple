import { Component, Input, signal } from '@angular/core'

@Component({
  selector: 'jm-why',
  template: ` <details (toggle)="toggle($event)">
    <summary>Why?</summary>
    @if (proof(); as p) {
      <p role="status">
        @if (p.error) {
          This explanation is unavailable. Reopen the Space to check access.
        } @else if (!p.verified) {
          The saved revision could not be verified. Check the document before relying on it.
        } @else {
          {{ p.requester }} approved {{ p.count }} {{ p.count === 1 ? 'item' : 'items'
          }}{{ p.source ? ' from ' + p.source + ' for ' + p.target : '' }}. {{ p.savedBy }} saved revision
          {{ p.version }}. Just Maple checked the saved text against the approved items{{
            p.base ? ' and preserved revision ' + p.base : ''
          }}. This check covers the saved text only. It doesn’t assess the recommendations.
        }
      </p>
    } @else {
      <p role="status">Checking the saved revision…</p>
    }
    <ng-content />
  </details>`,
})
export class Why {
  @Input() path?: string
  @Input() set saved(value: unknown) {
    this.proof.set(value)
  }
  proof = signal<any>(null)
  private request?: AbortController
  async toggle(event: Event) {
    if (!this.path) return
    this.request?.abort()
    this.proof.set(null)
    if (!(event.currentTarget as HTMLDetailsElement).open) return
    const request = (this.request = new AbortController())
    try {
      const result = await fetch(this.path, { cache: 'no-store', signal: request.signal })
      if (!result.ok) throw Error()
      const data = await result.json()
      if (!request.signal.aborted) this.proof.set(data)
    } catch {
      if (!request.signal.aborted) this.proof.set({ error: true })
    }
  }
  ngOnDestroy() {
    this.request?.abort()
  }
}
