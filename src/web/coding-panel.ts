import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, Output, inject } from '@angular/core'
import { Icon } from '../../vendor/transit-angular/src/index'
import { api } from './delivery'

type Source = { id: string; repository: string; owner: string; device: string }

@Component({
  selector: 'jm-coding',
  imports: [Icon],
  styles: [`
    :host{display:block;margin:24px 0;border-top:1px solid var(--line);padding-top:20px;color:var(--ink)}
    h3{font:400 17px/22px Lato,Arial,sans-serif;margin:0 0 8px}
    p{color:var(--i2);font:400 15px/21px Lato,Arial,sans-serif}
  `],
  template: `
    @if(here?.id!==person && !here?.archived){
      <section aria-label="Coding access">
        <h3>Coding in this Space</h3>
        <p>A member can offer their own Mac and GitHub repository. The owner chooses whether this Space may use coding. A folder offer does not run code. Turning coding off expires its offers.</p>
        @if(here.role==='owner'){
          <button class="pill" [disabled]="busy || !device" (click)="changeGrant(!here.codingEnabled)">
            {{here.codingEnabled?'Turn off coding':'Allow coding in this Space'}}
          </button>
        }
        @if(here.codingEnabled){
          @if(macShell && here.role!=='viewer'){
            <a class="row" [href]="'/native-code?space='+here.id+'&epoch='+here.epoch">
              <tr-icon name="chip"/><span>Offer a repository from this Mac<small>Choose its exact folder in the Mac app</small></span>
            </a>
          } @else if(here.role!=='viewer'){
            <p>Open this Space in the Mac app to offer a repository on that computer.</p>
          }
          @for(source of sources;track source.id){
            <div class="row"><tr-icon name="code"/><span>{{source.repository}}<small>{{source.device}}</small></span>
              @if(source.owner===person){<button class="pill" [disabled]="busy" (click)="revoke(source.id)">Remove</button>}
            </div>
          } @empty {<p>No repositories have been offered to this Space.</p>}
        }
        @if(error){<p role="alert">{{error}}</p>}
      </section>
    }
  `,
})
export class CodingPanel implements OnChanges {
  private readonly cd = inject(ChangeDetectorRef)
  @Input({ required: true }) here: any
  @Input({ required: true }) person = ''
  @Input() device: string | null = null
  @Input() macShell = false
  @Output() changed = new EventEmitter<void>()
  sources: Source[] = []
  busy = false
  error = ''
  private request = 0

  ngOnChanges() { void this.load() }

  async load() {
    const generation = ++this.request
    const { id: scope, epoch, codingEnabled } = this.here ?? {}
    if (!codingEnabled) { this.sources = []; this.error = ''; this.cd.markForCheck(); return }
    try {
      const sources = await api('coding/sources', { action: 'list', scope, epoch }) as Source[]
      if (generation !== this.request || !this.here?.codingEnabled ||
          this.here.id !== scope || this.here.epoch !== epoch) return
      this.sources = sources
      this.error = ''
      this.cd.markForCheck()
    } catch {
      if (generation === this.request) this.error = 'Could not load this Space’s repositories.'
      this.cd.markForCheck()
    }
  }

  async changeGrant(enabled: boolean) {
    this.busy = true
    try {
      await api('coding/grant', { scope: this.here.id, epoch: this.here.epoch,
        device: this.device, enabled })
      this.changed.emit()
      this.error = ''
    } catch { this.error = 'Coding access changed. Refresh this Space and try again.' }
    finally { this.busy = false; this.cd.markForCheck() }
  }

  async revoke(source: string) {
    this.busy = true
    try {
      await api('coding/sources', { action: 'revoke', source })
      await this.load()
    } catch { this.error = 'Could not remove your repository offer.' }
    finally { this.busy = false; this.cd.markForCheck() }
  }
}
