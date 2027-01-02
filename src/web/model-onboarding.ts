import { ChangeDetectorRef, Component, inject, input, OnInit, output } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { api } from './delivery'
import { Provider } from './provider'

@Component({
  selector: 'jm-model-onboarding',
  imports: [FormsModule, Provider],
  styles: [`
    :host { display: block; max-width: 680px; margin: auto; padding: 24px 0 48px }
    h2 { margin: 0 0 12px; font-weight: 300 }
    section { border-top: 1px solid var(--line); padding: 20px 0 }
    .step { display: flex; gap: 16px; align-items: baseline; margin-bottom: 12px }
    .step small { color: var(--i2) }
    .choice { display: flex; flex-wrap: wrap; gap: 10px; align-items: center }
    .choice button { text-align: left; overflow-wrap: anywhere }
    .field { max-width: 240px }
    p { overflow-wrap: anywhere }
  `],
  template: `
    <h2>Connect your model</h2>
    <p>Your private conversation can answer questions once you choose a model. You can still read, search and write without one.</p>
    <section aria-label="Choose a provider">
      <div class="step"><small>01</small><h3>Choose where requests go</h3></div>
      <p class="sub">Your prompts and relevant context go to the provider you connect. The connection belongs to your account and can be shared with Spaces you join.</p>
      @if (localAvailable()) { <p>Local Ollama is available on this host.</p> }
      @if (loadingModels) { <p role="status">Loading available models…</p> }
      @if (models.length && !showProvider) {
        <button class="pill" type="button" (click)="showProvider = true">Use another provider</button>
      }
      @if (showProvider || (!models.length && !loadingModels)) {
        <jm-provider [scope]="scope()" [endpoint]="endpoint()" [configured]="configured()"
          [localAvailable]="localAvailable()" (changed)="onConnected($event)" />
      }
      @if (providerError) {
        <p role="alert">{{ providerError }}</p>
        <button class="pill" type="button" (click)="loadModels()">Retry model list</button>
      }
    </section>
    @if (models.length) {
      <section aria-label="Set a limit">
        <div class="step"><small>02</small><h3>Set a daily limit</h3></div>
        <p class="sub">This limits model calls from your private Space. Each call reserves room for up to 4,096 output tokens.</p>
        <label>Daily token limit<input class="field" type="number" min="1" step="1" [(ngModel)]="daily" (ngModelChange)="limitSaved = false"></label>
        <button class="pill" type="button" [disabled]="busy || !validLimit" (click)="saveLimit()">
          {{ limitSaved ? 'Change limit' : 'Set limit' }}
        </button>
        @if (limitSaved) { <p role="status">Daily limit set to {{ daily }} tokens.</p> }
      </section>
      <section aria-label="Choose a model">
        <div class="step"><small>03</small><h3>Choose a model</h3></div>
        <p class="sub">These models come from the connected provider.</p>
        <div class="choice">
          @for (model of models; track model) {
            <button class="pill" type="button" [disabled]="busy || !limitSaved" (click)="choose(model)">{{ model }}</button>
          }
        </div>
      </section>
    }
    @if (error) { <p role="alert">{{ error }}</p> }
    <button class="pill" type="button" [disabled]="busy" (click)="skip()">Continue without a model</button>
  `,
})
export class ModelOnboarding implements OnInit {
  private cd = inject(ChangeDetectorRef)
  scope = input.required<string>()
  endpoint = input<string>('')
  configured = input<boolean>(false)
  localAvailable = input<boolean>(false)
  limit = input<number | null>(null)
  finished = output<void>()
  models: string[] = []
  daily = 100000
  limitSaved = false
  loadingModels = false
  showProvider = false
  providerError = ''
  error = ''
  busy = false

  get validLimit() {
    return Number.isSafeInteger(this.daily) && this.daily > 0
  }
  ngOnInit() {
    if (this.limit() !== null) {
      this.daily = this.limit()!
      this.limitSaved = true
    }
    this.showProvider = !this.configured() && !this.localAvailable()
    if (this.configured() || this.localAvailable()) void this.loadModels()
  }
  async loadModels() {
    this.loadingModels = true
    this.providerError = ''
    try {
      this.models = await api('catalog', { scope: this.scope() })
      if (!this.models.length) this.providerError = 'This provider returned no available models.'
    } catch (error) {
      this.providerError = error instanceof Error ? error.message : 'Could not load models.'
    } finally {
      this.loadingModels = false
      this.cd.markForCheck()
    }
  }
  onConnected(models: string[]) {
    this.models = models
    this.providerError = models.length ? '' : 'This provider returned no available models.'
    this.showProvider = false
    this.limitSaved = false
    this.cd.markForCheck()
  }
  async saveLimit() {
    if (!this.validLimit) return
    this.busy = true
    this.error = ''
    try {
      await api('command', { key: crypto.randomUUID(), scope: this.scope(), action: 'allowance', limit: this.daily })
      this.limitSaved = true
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not set the limit.'
    } finally {
      this.busy = false
      this.cd.markForCheck()
    }
  }
  async choose(model: string) {
    if (!this.limitSaved) return
    this.busy = true
    this.error = ''
    try {
      await api('command', { key: crypto.randomUUID(), scope: this.scope(), action: 'model', model })
      this.finished.emit()
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not select the model.'
    } finally {
      this.busy = false
      this.cd.markForCheck()
    }
  }
  async skip() {
    this.busy = true
    this.error = ''
    try {
      await api('command', { key: crypto.randomUUID(), scope: this.scope(), action: 'dismissModelSetup' })
      this.finished.emit()
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not continue.'
    } finally {
      this.busy = false
      this.cd.markForCheck()
    }
  }
}
