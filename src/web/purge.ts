import { Component, Input, Output, EventEmitter, signal, OnChanges } from '@angular/core'
import { startAuthentication } from '@simplewebauthn/browser'
import { api } from './delivery'

@Component({
  selector: 'jm-purge',
  template: `
    @if (preview(); as p) {
      <section class="card" aria-label="Confirm permanent removal">
        <p>Remove {{ kind === 'message' ? 'this message' : 'revision ' + version }} permanently?</p>
        <p>
          This removes {{ p.impact.messages }} message{{ p.impact.messages === 1 ? '' : 's' }},
          {{ p.impact.revisions }} revision{{ p.impact.revisions === 1 ? '' : 's' }} and
          {{ p.impact.decisions }} decision{{ p.impact.decisions === 1 ? '' : 's' }}. Dependent answers
          disappear and affected work stops.
          @if (p.impact.media) {
            {{ p.impact.media }} unreferenced image{{ p.impact.media === 1 ? '' : 's' }} will also be removed.
          }
        </p>
        <p>
          @if (p.impact.copies) {
            <label
              ><input type="checkbox" [checked]="copies()" (change)="copies.set(!copies())" /> Also remove
              {{ p.impact.copies }} identical {{ p.impact.copies === 1 ? 'copy' : 'copies' }} in this
              Space.</label
            >
          }
          @if (p.impact.unresolved) {
            <strong
              >Other records containing this text will remain ({{ p.impact.unresolved }}). Review them
              separately.</strong
            >
          }
          Backups may retain the original. Restore reapplies removals. Exports, provider records and copies
          shared elsewhere may remain.
        </p>
        <div class="acts">
          <button type="button" class="pill" [disabled]="busy()" (click)="cancel()">Cancel</button>
          <button
            type="button"
            class="pill"
            [disabled]="busy() || (!!p.impact.copies && !copies())"
            (click)="confirm(p)"
          >
            Verify and remove permanently
          </button>
        </div>
      </section>
    } @else {
      <button type="button" class="pill" [disabled]="busy()" (click)="inspect()">
        Remove {{ kind === 'message' ? 'message' : 'revision' }}…
      </button>
    }
    @if (error()) {
      <p role="alert">{{ error() }}</p>
    }
  `,
})
export class Purge implements OnChanges {
  @Input() kind = 'message'
  @Input() scope = ''
  @Input() epoch = 0
  @Input() ref = ''
  @Input() version = 1
  @Output() removed = new EventEmitter<{ epoch: number }>()
  preview = signal<any>(null)
  error = signal('')
  busy = signal(false)
  copies = signal(false)
  private turn = 0
  ngOnDestroy() {
    this.cancel()
  }
  ngOnChanges() {
    this.cancel()
  }
  cancel() {
    this.turn++
    this.preview.set(null)
    this.error.set('')
    this.busy.set(false)
  }
  async inspect() {
    this.copies.set(false)
    const turn = ++this.turn
    this.error.set('')
    this.busy.set(true)
    try {
      const { kind, scope, epoch, ref, version } = this
      const p = await api('purge/preview', { kind, scope, epoch, ref, version })
      if (turn === this.turn) this.preview.set(p)
    } catch {
      if (turn === this.turn) this.error.set('Cannot preview removal. Check access and try again.')
    } finally {
      if (turn === this.turn) this.busy.set(false)
    }
  }
  async confirm(p: any) {
    this.busy.set(true)
    const turn = this.turn
    const path =
      this.kind === 'message'
        ? 'messages/' + this.ref + '/purge'
        : this.kind === 'notebook_revision'
        ? 'notebooks/pages/' + this.ref + '/revisions/' + this.version + '/purge'
        : 'documents/' + this.ref + '/revisions/' + this.version + '/purge'
    try {
      const response = await startAuthentication({ optionsJSON: p.options })
      if (turn !== this.turn) return
      const result = await api(path, { key: p.key, response, includeCopies: this.copies() })
      this.removed.emit(result)
    } catch {
      if (turn === this.turn) this.error.set('Removal unconfirmed. Refresh before trying again.')
    } finally {
      if (turn === this.turn) {
        this.preview.set(null)
        this.busy.set(false)
      }
    }
  }
}
