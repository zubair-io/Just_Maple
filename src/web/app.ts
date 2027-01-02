import { CorrectReview, NarrowReview } from './correct-review'
import { Alerts } from './notifications'
import { Purge } from './purge'
import { Why } from './why'
import { describeChoice, spaceMenu, groupDecisions, alertsFor, spaceStops, focusTarget, Decision } from './alerts'
import { Live, readState } from './live'
import { ModelsPanel } from './models-panel'
import { ModelOnboarding } from './model-onboarding'
import { Notebooks } from './notebooks'
import { CodingPanel } from './coding-panel'
import { audienceFor } from './audience'
import { Changes } from './changes'
import { DatePipe, NgTemplateOutlet } from '@angular/common'
import { Verdict } from './verdict'
import { DocumentEditor } from './document-editor'
import { api, deliverPending, enqueue, selectSpace, type PendingChoice } from './delivery'
import { PersonalDraft, currentDevice, allowedRequest, purgeChanged } from './drafts'
import { ChangeDetectorRef, Component, HostListener, inject } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import { FormsModule } from '@angular/forms'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { agentEnrollment } from './agent-enrollment'
import { verifyAgentDevice } from './agent-actions'
import { verifyNativeClient } from './native-session'
import { showStartupError } from './startup'
import { Icon, Network, Line, Panel, Composer, Stop } from '../../vendor/transit-angular/src/index'
@Component({
  selector: 'jm-app',
  imports: [
    Alerts,
    CorrectReview,
    NarrowReview,
    Purge,
    NgTemplateOutlet,
    Why,
    ModelsPanel,
    ModelOnboarding,
    Notebooks,
    CodingPanel,
    Changes,
    DatePipe,
    Verdict,
    FormsModule,
    Icon,
    Network,
    Line,
    Panel,
    Composer,
  ],
  templateUrl: './app.html',
  host: {
    '[class.one]': 'width<700',
    '[class.two]': 'width>=700 && width<1000',
    '[class.slim]': 'width<700',
  },
})
class JustMaple extends DocumentEditor {
  cd = inject(ChangeDetectorRef)
  get deviceHandle() { return this.state ? currentDevice(this.state) ?? null : null }
  state: any = null
  width = innerWidth
  openAttention = location.hash === '#attention'
  expanding = false
  page = 'home'
  pageReference: { id: string; head: number; title: string; space: string } | null = null
  active = ''
  native = new URLSearchParams(location.hash.slice(1)).get('native')
  backup: any = null
  keyName = ''
  removingKey = ''
  removingAgent = ''
  readonly enrollingAgent = agentEnrollment(location.hash, location.origin)
  agentReturn = ''
  resumeAgent() { if (this.agentReturn) location.assign(this.agentReturn) }
  private async passkeyAction(action: () => Promise<void>) {
    this.busy = true
    await this.attempt(action)
    this.busy = false
    this.cd.markForCheck()
  }
  async agentAction(device?: string) {
    await this.passkeyAction(async () => {
      const callback = await verifyAgentDevice(this.enrollingAgent, device)
      if (device) { this.removingAgent = ''; await this.refresh() }
      else if (callback) { this.agentReturn = callback; location.assign(callback) }
    })
  }
  async keyAction(handle?: string) {
    await this.passkeyAction(async () => {
      const r = await api('auth/begin', { kind: handle ? 'removeKey' : 'addKey', handle, name: this.keyName })
      const response = await startAuthentication({ optionsJSON: r.options })
      const result = await api('auth/finish', { key: r.key, response })
      if (handle) {
        this.removingKey = ''
        await this.refresh()
      } else this.backup = result
    })
  }
  async addBackup() {
    const r = this.backup
    this.backup = null
    await this.passkeyAction(async () => {
      const response = await startRegistration({ optionsJSON: r.options })
      await api('auth/finish', { key: r.key, response })
      this.keyName = ''
      await this.refresh()
    })
  }
  macShell = navigator.userAgent.includes('JustMapleMac')
  shell = navigator.userAgent.includes('JustMapleNative')
  returnToApp = ''
  homeOrigin = location.origin
  resumeNative() { if (this.returnToApp) location.assign(this.returnToApp) }
  async verifyClient(handle?: string) {
    this.busy = true
    await this.attempt(async () => {
      const callback = await verifyNativeClient(this.native, handle)
      if (handle) await this.refresh()
      else if (callback) {
        this.returnToApp = callback
        location.assign(callback)
      }
    })
    this.busy = false
    this.cd.markForCheck()
  }
  invite = new URLSearchParams(location.hash.slice(1)).get('invite') || ''
  name = ''
  inviteUnavailable = false
  query = ''
  link = ''
  role = 'viewer'
  problem = ''
  offline = false
  busy = false
  reply: any = null
  models: string[] = []
  drafts: Record<string, string> = {}
  selected: Record<string, boolean> = {}
  note = ''
  memoryState: any = {}
  async lookup(n?: any) {
    const view = this.memoryState
    const scope = this.here.id
    const token = (view.token = crypto.randomUUID())
    view.results = null
    await this.attempt(async () => {
      const results = await api(n ? 'versions' : 'search', { scope, id: n?.id, q: this.query })
      if (view.token === token && this.here?.id === scope) {
        view.results = results
        view.history = n?.id
      }
    })
  }
  date(at: number) {
    return at ? new Date(at).toLocaleString() : 'Date unavailable'
  }
  saveDecision() {
    const view = this.memoryState
    const body = this.note
    this.act('note', { id: view.edit?.id, version: view.edit?.version, body }, () => {
      if (view === this.memoryState && body === this.note) {
        this.note = ''
        this.memoryState = {}
      }
    })
  }
  icon = 'bulb'
  icons = ['bulb', 'flag', 'sprout', 'house', 'book', 'heart', 'cam', 'code', 'plane', 'cup']
  private seq = 0
  private fetching = false
  get me() {
    return this.state?.person
  }
  get spaces(): any[] {
    return this.state?.sections || []
  }
  get here() {
    return this.spaces.find((s) => s.id === this.active) || this.spaces[0]
  }
  get personal() {
    return this.here?.id === this.me?.id
  }
  get audience() {
    return audienceFor(this.me, this.here, this.spaces, this.reply)
  }
  get alerts() {
    return alertsFor(this.spaces, this.me?.id, this.decisions)
  }
  get decisionsBySpace() {
    return groupDecisions(this.alerts)
  }
  get stops(): Stop[] {
    return spaceStops(this.spaces, this.me, this.alerts, this.width < 700 ? 4 : 8)
  }
  trail: { page: string; scope: string; query: string; id: string }[] = []
  visit(id: string, page: string, scope = this.me.id, target = '') {
    this.trail.push({ page: this.page, scope: this.here.id, query: this.query, id })
    this.go(page, scope, true)
    if (target) focusTarget(target)
  }
  inspect(a: Decision, source = 'work-' + a.id) {
    this.visit(source, a.page, a.scope, a.id)
  }
  get menu(): Stop[] {
    return spaceMenu(this.personal,this.page)
  }
  get draftKey() {
    const reader = this.reply?.id || (this.here?.role === 'viewer' ? this.here.id : '')
    return reader ? 'private:' + reader + ':' + (this.reply?.job || '') : this.here?.id
  }
  private personalDraft?: PersonalDraft
  lastVerified = 0
  editDraft(key: string, text: string) {
    this.drafts[key] = text
    if (key === this.me?.id)
      void this.personalDraft?.write(text).catch(() => {
        this.problem = 'Draft saved in this tab only. Check device storage.'
        this.cd.markForCheck()
      })
  }
  get pendingPrefix() {
    return 'jm:outbox:' + this.me?.id + ':'
  }
  decisions: PendingChoice[] = []
  choiceSpace(id: string) {
    return this.spaces.find((s) => s.id === id)
  }
  decisionDetail(id: string) {
    return describeChoice(this.choiceSpace(id),this.me.id,id)
  }
  choose(item: PendingChoice, index: number) {
    try {
      selectSpace(item, index)
    } catch {
      this.problem = 'Check browser storage before continuing.'
      return
    }
    this.decisions = this.decisions.filter((d) => d.key !== item.key)
    if (index >= 0) void this.deliver(item.key)
  }
  async deliver(key: string) {
    const device = currentDevice(this.state)
    const result = await deliverPending(key, this.state)
    if (!result || currentDevice(this.state) !== device) return
    if (result.pending) {
      if (!this.decisions.some((d) => d.key === key)) this.decisions.push(result.pending)
    } else if (result.sent) await this.refresh(true)
    else if (result.error) {
      this.decisions = this.decisions.filter((d) => d.key !== key)
      this.problem = result.error
      const failed = result.restore
      if (failed && !this.drafts[failed.draftKey] && allowedRequest(failed, this.state))
        this.editDraft(failed.draftKey, failed.text)
    } else this.offline = true
    this.cd.markForCheck()
  }
  refreshView() {
    this.cd.markForCheck()
  }
  @HostListener('window:pagehide') hideEditor() {
    this.live.pause()
    this.stopPresence()
  }
  @HostListener('document:visibilitychange') visibility() {
    if (document.hidden) this.hideEditor()
    else void this.refresh()
  }
  private live = new Live(
    (delta) => this.refresh(delta),
    () => this.fetching,
  )
  constructor() {
    super()
    if (this.openAttention || this.invite || this.native) history.replaceState(null, '', '/')
    this.refresh()
  }
  @HostListener('window:offline') disconnected() {
    this.seq++
    this.live.pause()
    this.offline = true
    this.stopPresence()
  }
  @HostListener('window:online') connected() {
    void this.refresh()
  }
  @HostListener('window:resize') resized() {
    this.width = innerWidth
  }
  @HostListener('window:keydown.escape', ['$event']) escape(event: Event) {
    if (event.defaultPrevented || document.querySelector('.page-shell')) return
    if (this.doc) this.closeDocument()
    else {
      const last = this.trail.pop()
      if (!last) return this.go('home')
      this.go(last.page, last.scope, true)
      this.query = last.query
      focusTarget(last.id)
    }
  }
  async attempt(fn: () => Promise<void>) {
    this.problem = ''
    try {
      await fn()
    } catch (e: any) {
      if (this.invite && e.status === 410) this.inviteUnavailable = true
      else this.problem = e.message
    } finally {
      this.cd.markForCheck()
    }
  }
  @HostListener('window:maple-review') openReview() {
    if (this.doc) { this.problem = 'Finish editing, then open Work to review.'; return }
    this.openAttention = true
    void this.refresh()
  }
  async refresh(delta = false) {
    const n = ++this.seq
    this.fetching = true
    try {
      const state = await readState(delta ? this.state : undefined)
      if (n !== this.seq) return
      const old = this.here
      const device = currentDevice(state)
      const identityChanged =
        this.me && (this.me.id !== state.person?.id || currentDevice(this.state) !== device)
      if (identityChanged) {
        this.expanding = false
        this.trail = []
        this.decisions = []
        this.closeDocument()
        this.personalDraft?.clear()
        this.personalDraft = undefined
        for (const key of Object.keys(sessionStorage))
          if (key.startsWith(this.pendingPrefix)) sessionStorage.removeItem(key)
        this.drafts = {}
        this.link = ''
        this.note = ''
        this.reply = null
        this.active = ''
        this.memoryState = {}
        this.backup = null
        this.keyName = ''
        this.removingKey = ''
        this.query = ''
        this.selected = {}
        this.models = []
        this.page = 'home'
      }
      if (!this.personalDraft && !state.pending && device) {
        const storage = new PersonalDraft(device, (await api('draft-key', { device })).key)
        const value = await storage.read().catch(() => {
          this.problem = 'Could not recover this device’s draft.'
          return ''
        })
        if (n !== this.seq) return
        this.personalDraft = storage
        this.drafts[state.person.id] = value
      }
      const changed = purgeChanged(this.drafts, this.spaces, state.sections || [])
      if (!this.state || identityChanged) {
        for (const k of Object.keys(sessionStorage))
          if (k.startsWith('jm:outbox:') && !k.startsWith('jm:outbox:' + state.person?.id + ':'))
            sessionStorage.removeItem(k)
      }
      const firstVisit = !this.state || !this.me || identityChanged || !!this.state.pending ||
        (!!this.state.pendingInvites?.length && !state.pendingInvites?.length)
      this.state = state
      if (firstVisit && state.person && !state.pending && !state.pendingInvites?.length &&
          !state.person.model && state.person.modelSetupPending) {
        this.active = state.person.id
        this.page = 'setup'
      }
      this.lastVerified = Date.now()
      this.offline = false
      if (
        this.page === 'notes' &&
        (changed.has(old?.id) || JSON.stringify(old?.notes) !== JSON.stringify(this.here?.notes))
      ) {
        this.memoryState.results = null
        this.memoryState.token = null
        this.memoryState.forget = null
        if (this.memoryState.edit && !this.here?.notes.some((n: any) => n.id === this.memoryState.edit.id)) {
          this.memoryState = {}
          this.note = ''
        }
      }
      if (!this.me || state.pending) return
      if (this.openAttention) { this.openAttention = false; this.go('work', this.me.id) }
      for (const key of Object.keys(sessionStorage).filter((k) => k.startsWith(this.pendingPrefix))) {
        if (!this.offline) void this.deliver(key)
      }
      if (changed.size) {
        if (old && changed.has(old.id) && this.doc) {
          this.go('home')
          this.problem = 'Access changed. Reopen the Space to see the current version.'
        }
        this.selected = {}
        this.link = ''
      }
      if (
        !identityChanged &&
        old &&
        (!this.spaces.some((s) => s.id === old.id) ||
          this.here?.role !== old.role ||
          this.here?.archived !== old.archived)
      ) {
        const keepPeople = this.page === 'people' && this.spaces.some((s) => s.id === old.id)
        this.go(keepPeople ? 'people' : 'home', old.id)
        delete this.drafts[old.id]
        this.problem = 'Access changed. Your Spaces have been refreshed.'
      }
      if (this.reply && changed.has(this.reply.id)) {
        this.reply = null
        this.problem = 'Access changed. Check the audience before continuing.'
      }
    } catch {
      if (n === this.seq) this.offline = true
    } finally {
      if (n === this.seq || this.offline) this.fetching = false
      if (n === this.seq) this.live.sync(this.state, this.offline)
      this.syncPresence()
      this.cd.markForCheck()
    }
  }
  async login(register: boolean) {
    this.busy = true
    await this.attempt(async () => {
      let challenge
      if (register) {
        const r = await api('auth/begin', {
          kind: 'register',
          name: this.name,
          invite: this.invite,
        })
        const response = await startRegistration({ optionsJSON: r.options })
        challenge = await api('auth/finish', { key: r.key, response, invite: this.invite })
      }
      const r = challenge ?? (await api('auth/begin', { kind: 'login', invite: this.invite }))
      const response = await startAuthentication({ optionsJSON: r.options })
      await api('auth/finish', { key: r.key, response, invite: this.invite })
      this.invite = ''
      this.name = ''
      await this.refresh()
    })
    this.busy = false
    this.cd.markForCheck()
  }
  async logout() {
    await api('auth/signout')
    this.personalDraft?.clear()
    for (const key of Object.keys(sessionStorage).filter((k) => k.startsWith(this.pendingPrefix)))
      sessionStorage.removeItem(key)
    location.reload()
  }
  go(page: string, scope = this.here?.id, keep = false) {
    this.expanding = false
    this.pageReference = null
    if (!keep) this.trail = []
    this.closeDocument()
    this.active = page === 'home' ? this.me.id : scope
    this.page = page
    if (!keep && page === 'chat' && scope === this.me.id && this.decisions.length)
      focusTarget('choose-' + this.decisions[0].key)
    this.reply = null
    this.note = ''
    this.role = 'viewer'
    this.link = ''
    this.backup = null
    this.keyName = ''
    this.removingKey = ''
    this.query = ''
    this.memoryState = {}
    this.name = ''
    this.problem = ''
    if (page === 'models' && (this.here.connection?.configured || this.here.connection?.localAvailable))
      this.attempt(async () => {
        this.models = await api('catalog', { scope: this.here.id })
      })
  }
  open(key: string) {
    if (key === 'all') return this.visit(key, 'all', this.me.id, 'find-space')
    const action = this.alerts.find((a) => a.scope === key)
    if (action) return this.inspect(action, key)
    this.visit(key, 'chat', key)
  }
  async ownership(recipient: string, offer?: string, recovery?: string) {
    const { id: scope, epoch } = this.here
    await this.attempt(async () => {
      const { key, options } = await api('transfer/begin', { scope, epoch, recipient, offer, recovery })
      const response = await startAuthentication({ optionsJSON: options })
      await api('transfer/finish', { key, response })
      this.link = ''
      await this.refresh()
    })
  }
  async act(action: string, args: any = {}, after?: (r: any) => void) {
    await this.attempt(async () => {
      const r = await api('command', {
        key: crypto.randomUUID(),
        scope: this.here.id,
        epoch: this.here.epoch,
        action,
        ...args,
      })
      await this.refresh()
      if (action === 'narrow' && args.id && this.personal) focusTarget('job-' + args.id)
      after?.(r)
    })
  }
  create() { this.act('create', { name: this.name, icon: this.icon }, (r) => this.go('chat', r.id)) }
  askNotebookPage(page: { id: string; head: number; title: string }) {
    const source = this.here.id
    const scope = this.here.role === 'viewer' ? this.me.id : source
    this.go('chat', scope)
    if (scope !== source) this.reply = { id: source, name: this.label(source) }
    this.pageReference = { ...page, space: source }
    if (!this.drafts[this.draftKey]) this.editDraft(this.draftKey, 'Review the text on this Notebook page.')
  }
  send(text: string) {
    if (this.offline || this.here.archived) return
    const key = this.draftKey
    const scope = this.here.role === 'viewer' ? this.me.id : this.here.id
    const reader = this.here.role === 'viewer' ? this.here.id : this.reply?.id
    const id = crypto.randomUUID()
    const queueKey = this.pendingPrefix + id
    try {
      enqueue(queueKey, id, this.state, this.here, scope, reader, this.reply?.job, text, key, this.pageReference && this.pageReference.space === (reader || scope) ? this.pageReference : undefined)
    } catch {
      this.problem = 'Cannot queue this message. Check available browser storage.'
      return
    }
    this.editDraft(key, '')
    if (this.page === 'home' || this.here.role === 'viewer') this.go('chat', scope)
    this.reply = null
    this.pageReference = null
    void this.deliver(queueKey).then(() =>
      setTimeout(() => document.querySelector('.thread')?.lastElementChild?.scrollIntoView(), 60),
    )
  }
  privately(source = this.here.id, job?: string) {
    this.go('chat', this.me.id)
    this.reply = { id: source, name: this.label(source), job }
  }
  audienceOf(key: string) {
    return this.spaces
      .find((s) => s.id === key)
      ?.members.map((m: any) => m.name)
      .join(', ')
  }
  label(key: string) {
    return this.spaces.find((s) => s.id === key)?.name
  }
  job(key: string) {
    return this.here.jobs.find((j: any) => j.id === key)
  }
  share(j: any) {
    const anchors = j.findings
      .filter((f: any) => this.selected[j.id + ':' + j.generation + ':' + f.anchor])
      .map((f: any) => f.anchor)
    this.act('share', { id: j.id, generation: j.generation, anchors })
  }
  inviteSomeone() {
    this.act('invite', { role: this.role }, (r) => (this.link = r.url))
  }
  async copy() { await this.attempt(() => navigator.clipboard.writeText(this.link)) }
  conflict(c: any) { return this.here.docs.find((d: any) => d.id === c.doc) }
  matches(text: string) { return text.toLowerCase().includes(this.query.toLowerCase()) }
}
bootstrapApplication(JustMaple).catch(showStartupError)
