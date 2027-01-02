import { ChangeDetectorRef, Component, inject, input, output } from '@angular/core'
import { DatePipe } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { Icon } from '../../vendor/transit-angular/src/index'
import { api } from './delivery'
import { Provider } from './provider'
import { Spending } from './spending'

@Component({
  selector: 'jm-models',
  imports: [FormsModule, DatePipe, Icon, Provider, Spending],
  styles: [':host{display:block}'],
  template: `
    <p>{{here().provider}} · {{here().model||'No model connected'}}</p>
    <p class="sub">Shared work sends its authorized context to the selected provider.</p>
    @if (here().connection?.configured && !personal()) {
      <p class="sub">Connection shared by {{supplier()}} · {{here().connection.endpoint}}</p>
      @if (here().connection.owner===me().id || here().role==='owner') {
        <button class="pill" [disabled]="busy" (click)="unshare()">Stop using this connection</button>
      }
    }
    @if (!personal() && here().providerActivity?.length) {
      <details><summary>Provider changes</summary>
        @for (change of here().providerActivity; track change.id) {
          <p class="sub">{{change.text}} · {{change.at | date:'short'}}</p>
        }
      </details>
    }
    @if (personal()) {
      <p class="sub">Across Spaces using your connections today: {{me().providerUsage?.actual||0}} tokens measured · {{me().providerUsage?.pending||0}} pending.</p>
      <jm-provider [scope]="me().id" [endpoint]="here().connection?.endpoint||''"
        [configured]="!!here().connection?.configured" [localAvailable]="!!here().connection?.localAvailable"
        (changed)="updated.emit($event)" />
      @if (secondary().length) {<h3>Other connections</h3>}
      @for (connection of secondary(); track connection.id) {
        <details><summary>{{connection.endpoint}}</summary>
          <jm-provider [scope]="me().id" [connection]="connection.id" [endpoint]="connection.endpoint"
            [configured]="true" [localAvailable]="false" (changed)="secondaryChanged()" />
        </details>
      }
      <h3>Models on your Mac</h3>
      <p class="sub">Open Just Maple on the Mac, connect it in Signed-in devices, then choose a local model address there. The Mac app must stay open for calls.</p>
      @for (device of availableDevices(); track device.id) {
        <button class="row" [disabled]="busy" (click)="connectDevice(device.id)">
          <tr-icon name="chip"/><span>Use {{device.label}}<small>Available now · local model</small></span>
        </button>
      } @empty {<p class="sub">No Mac model is available right now.</p>}
      @if (adding) {
        <jm-provider [scope]="me().id" [connection]="newConnection" [localAvailable]="false"
          (changed)="secondaryChanged()" />
        <button class="pill" (click)="adding=false">Cancel</button>
      } @else {
        <button class="pill" (click)="newConnection=uuid();adding=true">Add another connection</button>
      }
    } @else if (!here().archived) {
      <h3>Share one of your connections</h3>
      <p class="sub">You pay for calls made with your connection. Other members can use it until you stop sharing or leave.</p>
      @for (connection of me().connections || []; track connection.id) {
        <button class="row" [disabled]="busy || here().connection?.id===connection.id"
          (click)="pending=connection.id"><tr-icon name="chip"/><span>{{connection.endpoint}}</span>
          @if (here().connection?.id===connection.id) {<tr-icon name="done"/>}
        </button>
      } @empty {
        <button class="pill" (click)="openPersonal.emit()">Connect a provider in Your Space</button>
      }
      @if (pendingConnection(); as connection) {
        <section class="allowance" aria-label="Review provider sharing">
          <h3>Share with {{here().name}}?</h3>
          <p>Provider: {{connection.endpoint}}</p>
          <p class="sub">Shared chat and selected Space documents may be sent to this provider for authorized work. Your private chat and other Spaces stay separate.</p>
          <p class="sub">Your account pays for these calls. Model calls stay paused until you set this Space’s daily token limit and choose a model. Charges depend on your provider’s rates.</p>
          @if (here().connection?.configured) {
            <p class="sub">This replaces the connection currently used by this Space.</p>
          }
          <button class="pill" [disabled]="busy" (click)="share(connection.id)">Share with {{here().name}}</button>
          <button class="pill" [disabled]="busy" (click)="pending=''">Cancel</button>
        </section>
      }
    }
    @if (error) {<p role="alert">{{error}}</p>}
    @if (here().budget; as budget) {
      <section class="allowance">
        <h3>Today · {{personal()?'Personal':here().name}}</h3>
        <p>{{budget.actual}} tokens measured · {{budget.reserved}} reserved · {{budget.estimated}} estimated</p>
        @for(entry of budget.models;track entry.model){<p class="sub">{{entry.model}} · {{entry.tokens}} measured tokens</p>}
        <p class="sub">{{budget.limit===null?'No daily limit':'Daily limit of '+budget.limit+' tokens'}} · Resets at 00:00 UTC</p>
        @if (canManage()) {
          <form class="recall" (ngSubmit)="setLimit()">
            <label>Daily token limit<input class="field" type="number" min="0" step="1" name="limit" [(ngModel)]="allowance"></label>
            <button class="pill" [disabled]="allowance===null||allowance<0">Set limit</button>
          </form>
          <p class="sub">Zero pauses new model calls. Each request reserves input space and up to 4,096 output tokens. Missing receipts count as estimates after 15 minutes.</p>
        }
        @if (!personal() && here().role==='owner') {
          <p class="sub">{{here().viewerLimit}} private model reads per Viewer per UTC day.</p>
          <form class="recall" (ngSubmit)="action.emit({action:'viewerLimit',args:{limit:quota.valueAsNumber}})">
            <label>Daily reads per Viewer<input #quota class="field" type="number" required min="0" max="20" step="1" [value]="here().viewerLimit"></label>
            <button class="pill" [disabled]="!quota.validity.valid">Set reads</button>
          </form>
        }
        @if (canManage() && here().model) {
          <jm-spending [model]="here().model" [budget]="budget.spending" (save)="action.emit($event)" />
        }
      </section>
    }
    @if (canManage()) {
      @for(model of models();track model){
        <button class="row" (click)="action.emit({action:'model',args:{model}})">
          <tr-icon name="chip"/><span>{{model}}</span>@if(model===here().model){<tr-icon name="done"/>}
        </button>
      }
    }
  `,
})
export class ModelsPanel {
  private cd = inject(ChangeDetectorRef)
  here = input.required<any>()
  me = input.required<any>()
  personal = input.required<boolean>()
  models = input.required<string[]>()
  devices = input<any[]>([])
  updated = output<string[]>()
  openPersonal = output<void>()
  action = output<{ action: string; args: any }>()
  allowance: number | null = null
  adding = false
  newConnection = ''
  pending = ''
  busy = false
  error = ''
  uuid() { return crypto.randomUUID() }
  secondary() { return (this.me().connections || []).filter((connection: any) => connection.id !== this.me().id) }
  pendingConnection() { return (this.me().connections || []).find((connection: any) => connection.id === this.pending) }
  availableDevices() {
    return this.devices().filter((device: any) => !device.revoked && device.model_ready &&
      Date.now() - device.last_seen < 45000)
  }
  async connectDevice(device: string) {
    await this.change('provider/device', { device, connection: this.me().id })
  }
  secondaryChanged() {
    this.adding = false
    this.updated.emit(this.models())
  }
  supplier() { return this.here().members.find((m: any) => m.id === this.here().connection?.owner)?.name || 'a member' }
  canManage() {
    const here = this.here(), me = this.me()
    return this.personal() || here.connection?.owner === me.id ||
      (!here.connection?.configured && here.connection?.localAvailable && here.role === 'owner')
  }
  setLimit() {
    this.action.emit({ action: 'allowance', args: { limit: this.allowance } })
    this.allowance = null
  }
  async share(connection: string) {
    await this.change('provider/share', { connection })
  }
  async unshare() {
    await this.change('provider/unshare', {})
  }
  private async change(path: string, args: any) {
    this.busy = true
    this.error = ''
    try {
      const result = await api(path, { key: crypto.randomUUID(), scope: this.here().id, ...args }, 12000)
      this.pending = ''
      let models: string[] = path === 'provider/device' ? result.models : []
      if (path === 'provider/share' || this.here().connection?.localAvailable) {
        try { models = await api('catalog', { scope: this.here().id }) }
        catch { this.error = 'The Space connection changed, but its model list is unavailable. Try again shortly.' }
      }
      this.updated.emit(models)
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not change the Space connection.'
    } finally {
      this.busy = false
      this.cd.markForCheck()
    }
  }
}
