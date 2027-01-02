import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, Output, inject } from '@angular/core'
import { Icon } from '../../vendor/transit-angular/src/index'
import { api } from './delivery'

type Source = { id: string; repository: string; owner: string; device: string }
type Job = { id: string; repository: string; actor: string; owner: string;
  brief: string; state: string; detail?: string; auto?: number; verification: string; tests: string;
  publicationUrl?: string | null; publicationDetail?: string | null;
  publication?: string | null; review?: { decision?: string; summary?: string;
    findings?: string[]; detail?: string } | null }
type Publication = { state: string; digest: string;
  snapshot: { repository: string; base: string; diff_sha256: string; files: string[] };
  approval?: { base: string; title: string } | null;
  review: { decision: string; summary: string; findings: string[] } }
type Evidence = { generation: number; verification: { state: string;
  evidence?: { base: string; files: string[]; diff_sha256: string; excerpt: string } };
  tests: { state: string; evidence?: { runner: string; exit: number;
    diff_sha256: string; output: string } } }

@Component({
  selector: 'jm-coding',
  imports: [Icon],
  styles: [`
    :host{display:block;margin:24px 0;border-top:1px solid var(--line);padding-top:20px;color:var(--ink)}
    h3{font:400 17px/22px Lato,Arial,sans-serif;margin:0 0 8px}
    p{color:var(--i2);font:400 15px/21px Lato,Arial,sans-serif}
    .paths{overflow-wrap:anywhere}
    pre{max-height:240px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--side);padding:12px;font:13px/18px 'JetBrains Mono',monospace}
    .code-request{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 12px;align-items:center;padding:12px 0;border-bottom:1px solid var(--line)}
    .code-request-head{grid-column:1/-1;display:flex;align-items:center;gap:10px;min-width:0}
    .code-request-head strong{font:400 17px/22px Lato,Arial,sans-serif;overflow-wrap:anywhere}
    .code-request small{grid-column:1;color:var(--i2);font:400 15px/21px Lato,Arial,sans-serif}
    .code-request .pill{grid-column:2;min-height:44px}
    .publication{padding:12px;margin:8px 0 18px;border:1px solid var(--line);background:var(--side)}
    .publication label{display:block;margin:12px 0 4px;color:var(--i2)}
    .publication input{box-sizing:border-box;width:100%;min-height:44px;padding:8px 10px;border:1px solid var(--line);background:var(--paper);color:var(--ink);font:inherit}
    .publication .pill{margin-top:16px;min-height:44px}
    @media(max-width:420px){.code-request small{grid-column:1/-1}.code-request .pill{grid-column:1;justify-self:start}}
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
          @if(jobs.length){
            <h3>Code requests</h3>
            @for(job of jobs;track job.id){
              <div class="code-request"><div class="code-request-head"><tr-icon name="code"/><strong>{{job.repository}}</strong></div>
                <small>{{jobStatus(job)}}</small>
                @if((job.verification!=='pending' || job.tests!=='pending') &&
                    (job.actor===person || job.owner===person)){
                  <button class="pill" [disabled]="busy" (click)="showEvidence(job.id)">Review checks</button>
                }
                @if(job.state==='ready_for_review' && !job.publication &&
                    (job.actor===person || job.owner===person)){
                  <button class="pill" [disabled]="busy || !device" (click)="requestReview(job.id)">Request code review</button>
                }
                @if((job.publication==='review_passed' || job.publication==='blocked') &&
                    job.review?.decision==='pass' && job.owner===person){
                  <button class="pill" [disabled]="busy || !device" (click)="showPublication(job)">Review PR</button>
                }
              </div>
              @if(job.publicationUrl){<p><a [href]="job.publicationUrl" target="_blank" rel="noopener noreferrer">Open the published PR ↗</a></p>}
              @if(publications[job.id]; as publication){
                <section class="publication" aria-label="Approve reviewed pull request">
                  <h3>Publish this reviewed change</h3>
                  <p>{{job.brief}}</p>
                  <p>{{publication.review.summary}}</p>
                  <p class="paths">{{publication.snapshot.files.join(', ')}}</p>
                  <p>Base commit {{publication.snapshot.base.slice(0,12)}}… · Diff {{publication.snapshot.diff_sha256.slice(0,12)}}…</p>
                  <label [for]="'pr-base-'+job.id">Target branch</label>
                  <input [id]="'pr-base-'+job.id" [value]="baseBranches[job.id] || ''"
                    (input)="baseBranches[job.id]=$any($event.target).value" placeholder="Enter the branch to merge into" autocomplete="off" />
                  <label [for]="'pr-title-'+job.id">Pull request title</label>
                  <input [id]="'pr-title-'+job.id" [value]="titles[job.id] || ''"
                    (input)="titles[job.id]=$any($event.target).value" autocomplete="off" />
                  <button class="pill" [disabled]="busy || !baseBranches[job.id]?.trim() || !titles[job.id]?.trim()"
                    (click)="approvePublication(job.id)">{{job.publication==='blocked'?'Retry approved PR':'Approve and open PR'}}</button>
                </section>
              }
              @if(job.publication==='changes_requested' && job.review?.findings?.length){
                <details><summary>Review findings</summary>
                  @if(job.review?.summary){<p>{{job.review?.summary}}</p>}
                  @for(finding of job.review?.findings;track finding){<p>{{finding}}</p>}
                </details>
              }
              @if(evidence[job.id]?.verification?.evidence; as proof){
                <section aria-label="Coding check evidence">
                  <p [attr.aria-label]="'Base revision '+proof.base">Base {{proof.base.slice(0,12)}}… · Git diff check passed</p>
                  <p class="paths">Changed: {{proof.files.join(', ')}}</p>
                  <p [attr.aria-label]="'Diff SHA-256 '+proof.diff_sha256">Diff fingerprint {{proof.diff_sha256.slice(0,12)}}…</p>
                  <pre>{{proof.excerpt}}</pre>
                </section>
              }
              @if(evidence[job.id]?.tests; as testRun){
                @if(testRun.evidence; as proof){
                  <section aria-label="Coding test evidence">
                    <p>{{proof.runner}} passed · exit {{proof.exit}} · diff {{proof.diff_sha256.slice(0,12)}}…</p>
                    <pre>{{proof.output}}</pre>
                  </section>
                } @else if(testRun.state==='stale' || testRun.state==='blocked'){
                  <p role="status">{{testRun.state==='stale'?'Test result belongs to another diff':'The test did not pass'}}</p>
                }
              }
            }
          }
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
  jobs: Job[] = []
  evidence: Record<string, Evidence> = {}
  publications: Record<string, Publication> = {}
  baseBranches: Record<string, string> = {}
  titles: Record<string, string> = {}
  busy = false
  error = ''
  private request = 0

  ngOnChanges() { void this.load() }

  async load() {
    const generation = ++this.request
    const { id: scope, epoch, codingEnabled } = this.here ?? {}
    if (!codingEnabled) { this.sources = []; this.jobs = []; this.evidence = {};
      this.publications = {}; this.baseBranches = {}; this.titles = {};
      this.error = ''; this.cd.markForCheck(); return }
    try {
      const [sources, jobs] = await Promise.all([
        api('coding/sources', { action: 'list', scope, epoch }) as Promise<Source[]>,
        api('coding/jobs', { action: 'list', scope, epoch }) as Promise<Job[]>,
      ])
      if (generation !== this.request || !this.here?.codingEnabled ||
          this.here.id !== scope || this.here.epoch !== epoch) return
      this.sources = sources
      this.jobs = jobs
      this.evidence = {}
      this.publications = {}
      this.error = ''
      this.cd.markForCheck()
    } catch {
      if (generation === this.request) this.error = 'Could not load this Space’s repositories.'
      this.cd.markForCheck()
    }
  }

  jobStatus(job: Job) {
    if (job.state === 'stopped') return 'Stopped'
    if (job.publication === 'reviewing' || job.publication === 'awaiting_review')
      return 'Independent code review in progress'
    if (job.publication === 'review_passed')
      return 'Independent review passed · owner approval pending'
    if (job.publication === 'approved' || job.publication === 'publishing')
      return 'Opening the approved pull request on the Mac'
    if (job.publication === 'published') return 'Pull request opened'
    if (job.publication === 'changes_requested')
      return 'Review found changes to make'
    if (job.publication === 'blocked' || job.publication === 'stopped')
      return job.publicationDetail || job.review?.detail || 'Independent review needs attention'
    if (job.state === 'ready_for_review')
      return 'Mac checks passed · review changes before a PR'
    if (job.tests === 'stale') return 'Test result belongs to another diff'
    if (job.tests === 'blocked') return 'Bun test did not pass'
    if (job.verification === 'blocked') return 'Check blocked · changes need another pass'
    if (job.state === 'blocked') return job.detail || 'Needs review'
    if (job.verification === 'completed' && job.tests === 'completed')
      return 'Git diff and Bun tests passed · review needed'
    if (job.verification === 'completed') return 'Git diff check passed · tests pending'
    if (job.tests === 'completed') return 'Bun tests passed · diff check pending'
    if (job.state === 'verifying' && job.auto) return job.detail || 'Coding agent working'
    return ({ waiting_permission: 'Needs Mac owner', queued: 'Waiting for Mac',
      claimed: 'Preparing on Mac', waiting_device: 'Mac unavailable',
      verifying: 'Changes are not verified', stopped: 'Stopped' } as Record<string, string>)[job.state]
      ?? 'Status unavailable'
  }

  async showEvidence(job: string) {
    this.busy = true
    try {
      const proof = await api('coding/jobs', { action: 'evidence', scope: this.here.id,
        job }) as Evidence
      this.evidence[job] = proof
      this.error = ''
    } catch { this.error = 'Could not load the latest check evidence.' }
    finally { this.busy = false; this.cd.markForCheck() }
  }

  async showPublication(job: Job) {
    this.busy = true
    try {
      const [publication, proof] = await Promise.all([
        api('coding/publication', { action: 'status', job: job.id }) as Promise<Publication>,
        api('coding/jobs', { action: 'evidence', scope: this.here.id, job: job.id }) as Promise<Evidence>,
      ])
      if (!['review_passed', 'blocked'].includes(publication.state) ||
          publication.review?.decision !== 'pass' ||
          publication.snapshot.diff_sha256 !== proof.verification.evidence?.diff_sha256 ||
          publication.snapshot.diff_sha256 !== proof.tests.evidence?.diff_sha256)
        throw new Error('The checked change is no longer ready')
      this.publications[job.id] = publication
      this.evidence[job.id] = proof
      this.titles[job.id] = publication.approval?.title || job.brief.slice(0, 120)
      this.baseBranches[job.id] = publication.approval?.base || ''
      this.error = ''
    } catch { this.error = 'Could not load the reviewed change. Refresh before approving.' }
    finally { this.busy = false; this.cd.markForCheck() }
  }

  async requestReview(job: string) {
    if (!this.device) return
    this.busy = true
    try {
      await api('coding/publication', { action: 'review', job, device: this.device })
      await this.load()
    } catch { this.error = 'Could not start independent review. Check the Mac evidence.' }
    finally { this.busy = false; this.cd.markForCheck() }
  }

  async approvePublication(job: string) {
    const publication = this.publications[job]
    if (!publication || !this.device) return
    this.busy = true
    try {
      await api('coding/publication', { action: 'approve', job,
        digest: publication.digest, base: this.baseBranches[job].trim(),
        title: this.titles[job].trim(), device: this.device })
      await this.load()
    } catch { this.error = 'PR approval could not be saved. Check the review and branch.' }
    finally { this.busy = false; this.cd.markForCheck() }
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
