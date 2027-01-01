import {Spending} from './spending'
import { Changes } from './changes'
import { DatePipe } from '@angular/common'
import { Verdict } from './verdict'
import { DocumentEditor } from './document-editor'
import { api, deliverPending, enqueue, selectSpace, type PendingChoice } from './delivery'
import { PersonalDraft, currentDevice, allowedRequest, purgeChanged } from './drafts'
import { ChangeDetectorRef, Component, HostListener, inject } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import { FormsModule } from '@angular/forms'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { Icon, Line, Panel, Composer, Stop } from '../../vendor/transit-angular/src/index'

@Component({
  selector: 'jm-app',
  imports: [Spending, Changes, DatePipe, Verdict, FormsModule, Icon, Line, Panel, Composer],
  templateUrl: './app.html',
  host: {
    '[class.one]': 'width<700',
    '[class.two]': 'width>=700 && width<1000',
    '[class.slim]': 'width<700',
  },
})
class JustMaple extends DocumentEditor {
  cd = inject(ChangeDetectorRef)
  state: any = null
  width = innerWidth
  page = 'home'
  active = ''
  native = new URLSearchParams(location.hash.slice(1)).get('native')
  backup: any = null
  keyName = ''
  removingKey = ''
  async keyAction(handle?: string) {
    this.busy = true
    await this.attempt(async () => {
      const r = await api('auth/begin', { kind: handle ? 'removeKey' : 'addKey', handle, name: this.keyName })
      const response = await startAuthentication({ optionsJSON: r.options })
      const result = await api('auth/finish', { key: r.key, response })
      if (handle) {
        this.removingKey = ''
        await this.refresh()
      } else this.backup = result
    })
    this.busy = false
    this.cd.markForCheck()
  }
  async addBackup() {
    const r = this.backup
    this.busy = true
    this.backup = null
    await this.attempt(async () => {
      const response = await startRegistration({ optionsJSON: r.options })
      await api('auth/finish', { key: r.key, response })
      this.keyName = ''
      await this.refresh()
    })
    this.busy = false
    this.cd.markForCheck()
  }
  shell = navigator.userAgent.includes('JustMapleNative')
  returnToApp = ''
  homeOrigin = location.origin
  resumeNative() {
    if (this.returnToApp) location.assign(this.returnToApp)
  }
  async verifyClient(handle?: string) {
    this.busy = true
    await this.attempt(async () => {
      const native = handle
        ? undefined
        : JSON.parse(atob(this.native!.replaceAll('-', '+').replaceAll('_', '/')))
      const r = await api('auth/begin', { kind: handle ? 'revoke' : 'native', native, handle })
      const response = await startAuthentication({ optionsJSON: r.options })
      const result = await api('auth/finish', { key: r.key, response })
      if (handle) await this.refresh()
      else {
        this.returnToApp =
          'app.justmaple.blackmaple:/session?' +
          new URLSearchParams({ code: result.code, state: result.state })
        location.assign(this.returnToApp)
      }
    })
    this.busy = false
    this.cd.markForCheck()
  }
  invite = new URLSearchParams(location.hash.slice(1)).get('invite') || ''
  allowance: number | null = null
  clearAllowance = () => {
    this.allowance = null
  }
  name = ''
  setup = ''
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
    if (this.personal) {
      if (!this.reply || this.reply.id === this.me.id) return 'Only you'
      const space = this.spaces.find((s: any) => s.id === this.reply.id)
      return 'Only you · ' + this.reply.name + (space?.model ? ' model · Space allowance' : ' · No model')
    }
    if (this.here.role === 'viewer')
      return (
        'Ask privately · ' + this.here.name + (this.here.model ? ' model · Space allowance' : ' · No model')
      )
    return this.here.members.length === 1
      ? 'Only you'
      : 'Shared with ' +
          this.here.members
            .filter((m: any) => m.id !== this.me.id)
            .map((m: any) => m.name)
            .join(', ')
  }
  get alerts() {
    return this.spaces.flatMap((s) => [
      ...(s.id === this.me.id && this.decisions.length
        ? [{ scope: s.id, label: 'Choose a Space', detail: 'Private request', page: 'chat' }]
        : []),
      ...(s.transfer?.recipient === this.me.id
        ? [{ scope: s.id, label: 'Review ownership offer', detail: s.name, page: 'people' }]
        : []),
      ...s.jobs
        .filter((j: any) => ['waiting', 'blocked'].includes(j.state) && j.actor === this.me.id)
        .map((j: any) => ({
          scope: s.id,
          label: j.state === 'waiting' ? 'Review ' + j.findings.length + ' findings' : 'Check blocked work',
          detail: j.detail,
          page: 'chat',
        })),
      ...s.invitations
        .filter((i: any) => i.claimant)
        .map((i: any) => ({
          scope: s.id,
          label: 'Confirm ' + i.name,
          detail: 'Requested ' + i.role,
          page: 'people',
        })),
      ...s.conflicts.map(() => ({
        scope: s.id,
        label: 'Resolve edit',
        detail: 'Acceptance checklist',
        page: 'docs',
      })),
    ])
  }
  get stops(): Stop[] {
    const limit = this.width < 700 ? 4 : 8
    const displayed = this.spaces.filter((s) => !s.archived)
    const list: Stop[] = displayed.slice(0, limit + 1).map((s, i) => {
      const alert = this.alerts.find((a) => a.scope === s.id)
      const others = s.members.filter((m: any) => m.id !== this.me.id)
      return {
        id: s.id,
        label: s.name,
        initial: i ? undefined : this.me.name.slice(0, 1),
        icon: s.icon,
        attention: !!alert,
        detail:
          alert?.label || (others.length ? 'With ' + others.map((m: any) => m.name).join(', ') : 'Only you'),
      }
    })
    const left = displayed.length - list.length
    list.push(
      left
        ? { id: 'all', label: left + ' more spaces', icon: 'work' }
        : { id: 'new', label: 'New space', icon: 'plus', add: true },
    )
    return list
  }
  get menu(): Stop[] {
    const items = [
      ['chat', 'Conversation', 'chat'],
      ['docs', 'Documents', 'page'],
      ['people', 'People', 'all'],
      ['work', 'Work', 'work'],
      ['notes', 'Memory', 'note'],
      ['models', 'Models', 'chip'],
    ]
    return items
      .filter(([k]) => !this.personal || !['docs', 'people'].includes(k))
      .map(([id, label, icon]) => ({ id, label, icon, current: this.page === id }))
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
    const space = this.choiceSpace(id)
    if (!space) return ''
    const others = space.members.filter((m: any) => m.id !== this.me.id).map((m: any) => m.name)
    return [
      others.length ? 'With ' + others.join(', ') : 'Only you',
      space.docs[0]?.title || 'No documents',
      id.slice(0, 6),
    ].join(' · ')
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
    } else if (result.sent) await this.refresh()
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
    this.stopPresence()
  }
  @HostListener('document:visibilitychange') visibility() {
    if (document.hidden) this.stopPresence()
    else void this.refresh()
  }
  constructor() {
    super()
    if (this.invite || this.native) history.replaceState(null, '', '/')
    this.refresh()
    setInterval(() => {
      if (!this.fetching && !document.hidden && this.me) this.refresh()
    }, 850)
  }
  @HostListener('window:offline') disconnected() {
    this.seq++
    this.offline = true
    this.stopPresence()
  }
  @HostListener('window:online') connected() {
    void this.refresh()
  }
  @HostListener('window:resize') resized() {
    this.width = innerWidth
  }
  @HostListener('window:keydown.escape') escape() {
    if (this.doc) this.closeDocument()
    else this.go('home')
  }
  async attempt(fn: () => Promise<void>) {
    this.problem = ''
    try {
      await fn()
    } catch (e: any) {
      this.problem = e.message
    } finally {
      this.cd.markForCheck()
    }
  }
  async refresh() {
    const n = ++this.seq
    this.fetching = true
    try {
      const state = await api('state')
      if (n !== this.seq) return
      const old = this.here
      const device = currentDevice(state)
      const identityChanged =
        this.me && (this.me.id !== state.person?.id || currentDevice(this.state) !== device)
      if (identityChanged) {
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
      this.state = state
      this.lastVerified = Date.now()
      this.offline = false
      if (this.page === 'notes' && JSON.stringify(old?.notes) !== JSON.stringify(this.here?.notes)) {
        this.memoryState.results = null
        this.memoryState.token = null
        this.memoryState.forget = null
        if (this.memoryState.edit && !this.here?.notes.some((n: any) => n.id === this.memoryState.edit.id)) {
          this.memoryState = {}
          this.note = ''
        }
      }
      if (!this.me || state.pending) return
      for (const key of Object.keys(sessionStorage).filter((k) => k.startsWith(this.pendingPrefix))) {
        if (!this.offline) void this.deliver(key)
      }
      if (changed.size) {
        if (old && changed.has(old.id) && (this.doc || this.page === 'notes')) {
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
      this.syncPresence()
      this.cd.markForCheck()
    }
  }
  async login(register: boolean) {
    this.busy = true
    await this.attempt(async () => {
      if (register) {
        const r = await api('auth/begin', {
          kind: 'register',
          name: this.name,
          setup: this.setup,
          invite: this.invite,
        })
        const response = await startRegistration({ optionsJSON: r.options })
        await api('auth/finish', { key: r.key, response, invite: this.invite })
      }
      const r = await api('auth/begin', { kind: 'login', invite: this.invite })
      const response = await startAuthentication({ optionsJSON: r.options })
      await api('auth/finish', { key: r.key, response, invite: this.invite })
      this.invite = ''
      this.name = ''
      this.setup = ''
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
  go(page: string, scope = this.here?.id) {
    this.closeDocument()
    this.active = page === 'home' ? this.me.id : scope
    this.page = page
    if (page === 'chat' && scope === this.me.id && this.decisions.length)
      setTimeout(
        () =>
          document
            .querySelector('.thread section[aria-label="Choose a Space"]')
            ?.scrollIntoView({ block: 'nearest' }),
        60,
      )
    this.reply = null
    this.note = ''
    this.role = 'viewer'
    this.link = ''
    this.allowance = null
    this.backup = null
    this.keyName = ''
    this.removingKey = ''
    this.query = ''
    this.memoryState = {}
    this.name = ''
    this.problem = ''
    if (page === 'models')
      this.attempt(async () => {
        this.models = await api('catalog')
      })
  }
  open(key: string) {
    if (key === 'new' || key === 'all') return this.go(key)
    this.go(this.alerts.find((a) => a.scope === key)?.page || 'chat', key)
  }
  async ownership(recipient: string, offer?: string) {
    const { id: scope, epoch } = this.here
    await this.attempt(async () => {
      const { key, options } = await api('transfer/begin', { scope, epoch, recipient, offer })
      const response = await startAuthentication({ optionsJSON: options })
      await api('transfer/finish', { key, response })
      this.link = ''
      await this.refresh()
    })
  }
  async act(action: string, args: any = {}, after?: (r: any) => void) {
    await this.attempt(async () => {
      const r = await api('command', { key: crypto.randomUUID(), scope: this.here.id, action, ...args })
      await this.refresh()
      after?.(r)
    })
  }
  create() {
    this.act('create', { name: this.name, icon: this.icon }, (r) => this.go('chat', r.id))
  }
  send(text: string) {
    if (this.offline || this.here.archived) return
    const key = this.draftKey
    const scope = this.here.role === 'viewer' ? this.me.id : this.here.id
    const reader = this.here.role === 'viewer' ? this.here.id : this.reply?.id
    const id = crypto.randomUUID()
    const queueKey = this.pendingPrefix + id
    try {
      enqueue(queueKey, id, this.state, this.here, scope, reader, this.reply?.job, text, key)
    } catch {
      this.problem = 'Cannot queue this message. Check available browser storage.'
      return
    }
    this.editDraft(key, '')
    if (this.page === 'home' || this.here.role === 'viewer') this.go('chat', scope)
    this.reply = null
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
  async copy() {
    await this.attempt(() => navigator.clipboard.writeText(this.link))
  }
  conflict(c: any) {
    return this.here.docs.find((d: any) => d.id === c.doc)
  }
  matches(text: string) {
    return text.toLowerCase().includes(this.query.toLowerCase())
  }
}
bootstrapApplication(JustMaple).catch(console.error)
