import { ChangeDetectorRef, Component, inject, input, output } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { api } from './delivery'

@Component({
  selector: 'jm-provider',
  imports: [FormsModule],
  styles: [
    `
      :host {
        display: block;
        padding-block: 16px;
        border-block: 1px solid var(--line);
        margin-block: 16px;
      }
      form {
        display: grid;
        gap: 10px;
        max-width: 560px;
      }
      label {
        display: grid;
        gap: 4px;
      }
      p {
        overflow-wrap: anywhere;
      }
    `,
  ],
  template: `
    <h3>Model connection</h3>
    @if (configured()) {
      <p>Connected to {{ endpoint() }}</p>
      <button class="pill" type="button" [disabled]="busy" (click)="remove()">Disconnect</button>
      <button class="pill" type="button" [disabled]="busy" (click)="editing = !editing">
        {{ editing ? 'Cancel change' : 'Change connection' }}
      </button>
    } @else {
      <p>{{localAvailable()?'Local Ollama is available on this host.':'Connect your own OpenAI-compatible model provider.'}}</p>
    }
    @if (!configured() || editing) {
      <form (ngSubmit)="connect()">
      <label
        >OpenAI-compatible base URL<input
          class="field"
          type="url"
          name="endpoint"
          [(ngModel)]="address"
          required
          placeholder="https://example.com/v1"
          autocomplete="url"
      /></label>
      <label
        >API key<input
          class="field"
          type="password"
          name="credential"
          [(ngModel)]="credential"
          required
          autocomplete="off"
      /></label>
      <button class="pill" [disabled]="busy || !address || !credential">
        {{ busy ? 'Testing…' : 'Test and connect' }}
      </button>
      </form>
      <p class="sub">
        Changing the connection clears the selected model. Choose one below after connecting.
      </p>
    }
    @if (error) {
      <p role="alert">{{ error }}</p>
    }
  `,
})
export class Provider {
  private cd = inject(ChangeDetectorRef)
  scope = input.required<string>()
  connection = input<string>('')
  endpoint = input<string>('')
  configured = input<boolean>(false)
  localAvailable = input<boolean>(false)
  changed = output<string[]>()
  address = ''
  credential = ''
  busy = false
  error = ''
  editing = false
  private request?: { key: string; endpoint: string; credential: string; scope: string; connection?: string }
  async connect() {
    this.busy = true
    this.error = ''
    try {
      const endpoint = this.address.trim(), credential = this.credential, scope = this.scope()
      const connection = this.connection() || undefined
      if (!this.request || this.request.endpoint !== endpoint || this.request.credential !== credential ||
        this.request.scope !== scope || this.request.connection !== connection)
        this.request = { key: crypto.randomUUID(), endpoint, credential, scope, connection }
      const result = await api('provider', this.request, 12000)
      this.request = undefined
      this.credential = ''
      this.editing = false
      this.changed.emit(result.models)
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Connection failed'
    } finally {
      this.busy = false
      this.cd.markForCheck()
    }
  }
  async remove() {
    this.busy = true
    this.error = ''
    try {
      await api('provider/disconnect', { key: crypto.randomUUID(), scope: this.scope(), connection: this.connection() || undefined })
      this.credential = ''
      this.address = ''
      this.editing = false
      let models: string[] = []
      if (this.localAvailable()) {
        try { models = await api('catalog', { scope: this.scope() }) } catch {}
      }
      this.changed.emit(models)
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Connection failed'
    } finally {
      this.busy = false
      this.cd.markForCheck()
    }
  }
}
