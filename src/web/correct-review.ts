import { Component, input, output } from '@angular/core'

@Component({
  selector: 'jm-correct',
  template: `
    @if (job().reviewScope.limited) {
      <p>Revised review · {{ titles() }} · {{ destination() }}</p>
    }
    @if (['queued', 'running', 'waiting'].includes(job().state) && source()) {
      @if (editing === job().generation) {
        <fieldset>
          <legend>Review in {{ source().name }}</legend>
          @for (d of job().reviewScope.docs; track d.id) {
            <label class="pick"
              ><input type="checkbox" [checked]="chosen.has(d.id)" (change)="toggle(d.id)" />{{ title(d) }} ·
              revision {{ d.head }}</label
            >
          }
          <label
            >Destination
            <select [value]="target" (change)="choose($any($event.target).value)">
              <option value="">Keep private</option>
              @for (s of destinations(); track s.id) {
                <option [value]="s.id" [selected]="s.id === target">{{ s.name }}</option>
              }
            </select>
          </label>
          <p>
            All findings will be checked again. Previous selections will clear. Work already run still counts
            toward usage.
            @if (target) {
              You’ll choose what to share after checking the new findings.
            }
          </p>
          <div class="acts">
            <button class="pill go" [disabled]="!valid()" (click)="submit()">Recheck {{job().reviewScope.resource==='page'?'pages':'documents'}}</button>
            <button class="pill" (click)="editing = null">Cancel</button>
          </div>
        </fieldset>
      } @else {
        <button class="pill" (click)="open()">Correct review</button>
      }
    }
  `,
  styles: [
    `
      fieldset {
        border: 0;
        padding: 0;
        margin: 1em 0;
        min-width: 0;
      }
      legend {
        font-weight: bold;
      }
      select {
        display: block;
        max-width: 100%;
        margin: 0.4em 0;
      }
      p {
        overflow-wrap: anywhere;
      }
    `,
  ],
})
export class CorrectReview {
  job = input.required<any>()
  spaces = input.required<any[]>()
  correct = output<any>()
  editing: number | null = null
  chosen = new Set<string>()
  target = ''
  epoch?: number
  source() {
    return this.spaces().find((s) => s.id === this.job().source)
  }
  destinations() {
    return this.spaces().filter(
      (s) =>
        this.source()?.role === 'owner' &&
        s.id !== this.job().scope &&
        s.id !== this.job().source &&
        !s.archived &&
        s.role !== 'viewer',
    )
  }
  destination() {
    return this.job().target ? this.spaces().find((s) => s.id === this.job().target)?.name : 'Private'
  }
  title(d: any) {
    return d.title || this.source()?.docs.find((a: any) => a.id === d.id)?.title || 'Unavailable'
  }
  titles() {
    return this.job()
      .reviewScope.docs.map((d: any) => this.title(d))
      .join(', ')
  }
  choose(key: string) {
    this.target = key
    this.epoch = this.destinations().find((s) => s.id === key)?.epoch
  }
  open() {
    const j = this.job()
    this.editing = j.generation
    this.chosen = new Set(j.reviewScope.docs.map((d: any) => d.id))
    this.choose(j.target || '')
  }
  toggle(id: string) {
    if (this.chosen.has(id)) this.chosen.delete(id)
    else this.chosen.add(id)
  }
  valid() {
    const j = this.job()
    return (
      this.chosen.size &&
      (this.chosen.size !== j.reviewScope.docs.length || this.target !== (j.target || '')) &&
      (!this.target || this.destinations().some((s) => s.id === this.target && s.epoch === this.epoch))
    )
  }
  submit() {
    if (this.valid())
      this.correct.emit({
        id: this.job().id,
        generation: this.editing,
        target: this.target || null,
        targetEpoch: this.epoch,
        docs: [...this.chosen],
      })
  }
}

@Component({
  selector: 'jm-narrow',
  template: `
    <section class="result" tabindex="-1" [id]="'narrow-' + turn().id" aria-label="Review correction">
      <h3>
        {{ turn().corrections.length > 1 ? 'Which review should change?' : 'Recheck only this document?' }}
      </h3>
      <p>
        Rechecking replaces the findings, clears selections and uses the Space allowance. Sharing still needs
        approval.
      </p>
      @for (c of turn().corrections; track c.id) {
        <button
          class="row"
          [disabled]="!available(c)"
          (click)="choose.emit({ message: turn().id, id: c.id, generation: c.generation })"
        >
          <span
            >Recheck {{ document(c)?.title || 'Unavailable' }} · revision {{ c.document.head }}
            <small
              >{{ space(c.source)?.name }} · {{ c.target ? 'For ' + space(c.target)?.name : 'Private' }} ·
              {{ time(c.created) }}</small
            >
            <small>{{ c.prompt }}</small></span
          >
        </button>
      }
      <button class="pill" (click)="choose.emit({ message: turn().id, id: null })">
        Keep reviews unchanged
      </button>
    </section>
  `,
  styles: [
    `
      button.row span {
        overflow-wrap: anywhere;
        white-space: normal;
        min-width: 0;
      }
      small {
        display: block;
      }
    `,
  ],
})
export class NarrowReview {
  turn = input.required<any>()
  spaces = input.required<any[]>()
  choose = output<any>()
  space(id: string) {
    return this.spaces().find((s) => s.id === id)
  }
  document(c: any) {
    return this.space(c.source)?.docs.find((d: any) => d.id === c.document.id)
  }
  available(c: any) {
    return this.document(c)?.head === c.document.head && (!c.target || !!this.space(c.target))
  }
  time(at: number) {
    return new Date(at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })
  }
}
