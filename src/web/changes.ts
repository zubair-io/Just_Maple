import { Component, input, output } from '@angular/core'
import { DatePipe } from '@angular/common'

interface Change {
  anchor: number
  author: string
  document: string
  title: string
  revision: number
  restored: number | null
  added: string
  removed: string
  at: number
}

@Component({
  selector: 'jm-changes',
  imports: [DatePipe],
  styles: [
    `
      :host {
        display: block;
        margin-block: 12px;
        overflow-wrap: anywhere;
      }
      details {
        border-top: 1px solid var(--line);
        padding-block: 10px;
      }
      summary {
        cursor: pointer;
        min-height: 44px;
      }
      small {
        display: block;
        color: var(--i2);
        margin-left: 20px;
      }
      p {
        white-space: pre-wrap;
        margin-block: 8px;
      }
    `,
  ],
  template: `
    @for (c of changes(); track c.anchor) {
      <details>
        <summary>
          {{ c.anchor }}. {{ c.title }} · revision {{ c.revision }}
          <small
            >{{ c.author }}
            {{ c.restored ? 'restored revision ' + c.restored : c.revision === 1 ? 'created' : 'edited' }} ·
            {{ c.at | date: 'short' }}</small
          >
        </summary>
        @if (c.removed) {
          <p>Removed · {{ c.removed }}</p>
        }
        @if (c.added) {
          <p>Added · {{ c.added }}</p>
        }
        @if (!c.added && !c.removed) {
          <p>No text changed.</p>
        }
        <button class="pill" (click)="open.emit(c)">Open revision {{ c.revision }}</button>
      </details>
    }
  `,
})
export class Changes {
  readonly changes = input.required<Change[]>()
  readonly open = output<Change>()
}
