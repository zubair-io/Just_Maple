import { Component, input, output } from '@angular/core'
import { FormsModule } from '@angular/forms'

interface Judgment {
  id: string
  name: string
  actor: string
  reason: string | null
  at: number
  verdict: 'accept' | 'withdraw' | 'changes' | 'sound'
}
interface Assessment {
  version: string
  prior: string | null
  label: string
  history: Judgment[]
  accepted: boolean
  historical: boolean
  review?: Judgment
}

@Component({
  selector: 'jm-verdict',
  imports: [FormsModule],
  styles: [
    `
      :host {
        display: block;
        margin-block: 12px;
        overflow-wrap: anywhere;
      }
      summary {
        cursor: pointer;
        color: var(--i2);
        padding-block: 10px;
      }
      textarea {
        display: block;
        width: 100%;
        box-sizing: border-box;
        padding: 12px;
        background: var(--float);
        resize: vertical;
        border-radius: 8px;
      }
      textarea:focus-visible {
        outline: 2px solid var(--mark);
      }
      small {
        display: block;
      }
    `,
  ],
  template: `
    @let a = assessment();
    <details>
      <summary>
        {{ a.label }}{{ a.review ? (a.review.verdict === 'changes' ? ' · needs changes' : ' · reviewed') : ''
        }}{{ a.accepted ? ' · accepted' : a.history.length ? '' : ' · review' }}
      </summary>
      @for (item of a.history; track item.id) {
        <p>
          <small class="sub" [title]="item.actor"
            >{{ item.name }} · {{ labels[item.verdict] }} · {{ when(item.at) }}</small
          >{{ item.reason }}
        </p>
      }
      @if (editable()) {
        <p class="sub">
          {{ personal() ? 'Only you can see these notes.' : 'Everyone in this Space can read these notes.' }}
        </p>
        <textarea
          aria-label="Review notes"
          rows="2"
          maxlength="1000"
          placeholder="What did you check?"
          [(ngModel)]="reason"
        ></textarea>
        <div class="acts">
          <button class="pill" [disabled]="!reason.trim()" (click)="submit('changes')">Needs changes</button>
          <button class="pill" [disabled]="!reason.trim()" (click)="submit('sound')">Looks right</button>
          @if (requester() && (!a.historical || a.accepted)) {
            <button class="pill" (click)="submit(a.accepted ? 'withdraw' : 'accept')">
              {{ a.accepted ? 'Withdraw acceptance' : 'Accept this version' }}
            </button>
          }
        </div>
      }
    </details>
    @if (a.historical) {
      <small class="sub"
        >A newer revision exists. Checks and decisions here apply only to the saved version.</small
      >
    }
  `,
})
export class Verdict {
  readonly assessment = input.required<Assessment>()
  readonly editable = input.required<boolean>()
  readonly requester = input.required<boolean>()
  readonly personal = input.required<boolean>()
  readonly decide = output<{ args: object; done: () => void }>()
  readonly labels = {
    accept: 'Accepted',
    withdraw: 'Acceptance withdrawn',
    changes: 'Needs changes',
    sound: 'Looks right',
  }
  reason = ''
  when(at: number) {
    return new Date(at).toLocaleString()
  }
  submit(verdict: Judgment['verdict']) {
    const { version, prior } = this.assessment()
    const reason = this.reason
    const critique = verdict === 'changes' || verdict === 'sound'
    this.decide.emit({
      args: { version, prior, verdict, reason: critique ? reason : '' },
      done: () => {
        if (critique && this.reason === reason) this.reason = ''
      },
    })
  }
}
