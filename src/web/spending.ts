import { Component, input, output } from '@angular/core'
import { FormsModule } from '@angular/forms'

type Charge = {
  attempt: string
  revision: number
  period: string
  maximum: number
  amount: number | null
  kind: string | null
}
type Budget = {
  version: number
  model: string
  cap: number
  inputRate: number
  outputRate: number
  fixed: number
  settled: number
  reserved: number
  estimated: number
  pending: Charge[]
  over?: string
}

@Component({
  selector: 'jm-spending',
  imports: [FormsModule],
  styles: [
    `
      :host {
        display: block;
        margin: 20px 0;
      }
      form {
        display: grid;
        gap: 14px;
        margin: 16px 0;
      }
      label {
        display: grid;
        gap: 6px;
        min-width: 0;
      }
      button {
        justify-self: start;
      }
      summary {
        cursor: pointer;
        padding: 10px 0;
      }
    `,
  ],
  template: `
    @if (budget(); as b) {
      <h3>Daily cost · USD</h3>
      <p>{{ usd(b.settled) }} settled · {{ usd(b.reserved) }} reserved · {{ usd(b.estimated) }} estimated</p>
      <p class="sub">{{ usd(b.cap) }} daily limit · {{ b.model }} · rates v{{ b.version }}</p>
      @if (b.model !== model()) {
        <p role="alert">Confirm the new model’s rates to continue.</p>
      }
      @if (b.over || b.settled + b.reserved + b.estimated > b.cap) {
        <p role="alert">Limit exceeded {{ b.over || 'today' }}. Check the charges before continuing.</p>
      }
      @if (b.pending.length) {
        <details>
          <summary>Check charges</summary>
          <p class="sub">
            Up to 20 calls, with unresolved charges first. A missing receipt holds the full reservation for 15
            minutes, then becomes an estimate.
          </p>
          @for (row of b.pending; track row.attempt + ':' + row.revision) {
            <details>
              <summary>
                {{ row.period }} · {{ row.attempt.slice(0, 8) }} · {{ row.kind || 'reserved' }} ·
                {{ usd(row.amount ?? row.maximum) }}
              </summary>
              <form
                (ngSubmit)="
                  save.emit({
                    action: 'adjust',
                    args: {
                      attempt: row.attempt,
                      revision: row.revision,
                      amount: micro(amount.value),
                      reason: reason.value,
                      proof: proof.value,
                    },
                  })
                "
              >
                <label
                  >Corrected total in USD<input class="field" #amount inputmode="decimal" required
                /></label>
                <label>Reason<input class="field" #reason maxlength="300" required /></label>
                <label>Evidence reference<input class="field" #proof maxlength="300" required /></label>
                <p class="sub">
                  Use a statement reference without secrets. A late receipt can correct this amount.
                </p>
                <button class="pill">Record correction</button>
              </form>
            </details>
          }
        </details>
      }
    }
    <details>
      <summary>{{ budget() ? 'Change rates and limit' : 'Set a cost limit' }}</summary>
      <p class="sub">
        Apply your own USD rates to {{ model() }}. This estimates local usage. It does not connect a payment
        account. The daily limit applies across models and resets at UTC midnight.
      </p>
      <form
        (ngSubmit)="
          save.emit({
            action: 'tariff',
            args: {
              model: model(),
              version: budget()?.version ?? 0,
              cap: micro(cap.value),
              inputRate: rate(i.value),
              outputRate: rate(o.value),
              fixed: micro(f.value),
            },
          })
        "
      >
        <label
          >Daily limit in USD<input class="field" #cap inputmode="decimal" [value]="initial('cap')" required
        /></label>
        <label
          >Input USD per million tokens<input
            class="field"
            #i
            inputmode="numeric"
            [value]="budget()?.inputRate ?? 0"
            required
        /></label>
        <label
          >Output USD per million tokens<input
            class="field"
            #o
            inputmode="numeric"
            [value]="budget()?.outputRate ?? 0"
            required
        /></label>
        <label
          >Fixed USD per call<input class="field" #f inputmode="decimal" [value]="initial('fixed')" required
        /></label>
        <p class="sub">
          Enter whole dollars for token rates. The limit and fixed cost allow up to six decimal places.
          Include every applicable rate.
        </p>
        <button class="pill">Approve rates</button>
      </form>
    </details>
  `,
})
export class Spending {
  budget = input.required<Budget | null>()
  model = input.required<string>()
  save = output<{ action: string; args: object }>()
  usd(n: number) {
    return '$' + (n / 1000000).toFixed(6).replace(/(\.\d\d\d*?)0+$/, '$1')
  }
  initial(k: 'cap' | 'fixed') {
    return this.budget() ? this.budget()![k] / 1000000 : k === 'fixed' ? 0 : ''
  }
  rate(text: string) {
    return /^\d+$/.test(text) ? Number(text) : null
  }
  micro(text: string) {
    const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text)
    return m ? Number(m[1] + (m[2] || '').padEnd(6, '0')) : null
  }
}
