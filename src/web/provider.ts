import { Component, input, output } from '@angular/core'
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
    } @else {
      <p>Local Ollama is available on this host.</p>
    }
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
    @if (error) {
      <p role="alert">{{ error }}</p>
    }
    <p class="sub">
      The selected model is cleared when this connection changes. Choose one below after connecting.
    </p>
  `,
})
export class Provider {
  scope = input.required<string>()
  endpoint = input<string>('')
  configured = input<boolean>(false)
  changed = output<string[]>()
  address = ''
  credential = ''
  busy = false
  error = ''
  async connect() {
    this.busy = true
    this.error = ''
    try {
      const result = await api('provider', {
        key: crypto.randomUUID(),
        scope: this.scope(),
        endpoint: this.address.trim(),
        credential: this.credential,
      })
      this.credential = ''
      this.changed.emit(result.models)
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Connection failed'
    } finally {
      this.busy = false
    }
  }
  async remove() {
    this.busy = true
    this.error = ''
    try {
      await api('provider/disconnect', { key: crypto.randomUUID(), scope: this.scope() })
      this.credential = ''
      this.address = ''
      this.changed.emit(await api('catalog', { scope: this.scope() }))
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Connection failed'
    } finally {
      this.busy = false
    }
  }
}
