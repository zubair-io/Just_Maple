import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, Input, OnChanges, OnDestroy, ViewChild, inject } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { api } from './delivery'

const empty = () => ({ type: 'doc', content: [{ type: 'paragraph' }] })

@Component({
  selector: 'jm-notebooks',
  imports: [FormsModule],
  styles: [`
    :host{display:block;max-width:850px}
    .actions{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}
    .surface{min-height:280px;padding:22px;background:var(--float);border:1px solid var(--i3);border-radius:6px}
    .surface:focus-within{outline:2px solid var(--mark)}
    .surface :is(h1,h2,h3,p,ul,ol){margin:0 0 12px}
    .surface ul,.surface ol{padding-left:24px}
    .surface .ProseMirror{min-height:230px;outline:none;white-space:pre-wrap;overflow-wrap:anywhere}
    .toolbar{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
    .toolbar button{min-height:44px;min-width:44px}
    .toolbar button[aria-pressed=true]{color:var(--active);box-shadow:inset 0 -2px var(--mark)}
    .revisions{white-space:pre-wrap;background:var(--side);padding:16px;max-height:200px;overflow:auto}
  `],
  template: `
    @if (problem) {<p role="alert">{{problem}}</p>}
    @if (!book) {
      <h3>Notebooks</h3>
      @for (item of books; track item.id) {
        <button class="row" (click)="openBook(item)"><span>{{item.title}}<small>{{item.pages.length}} pages</small></span></button>
      }
      @if (canWrite) {
        <label>New notebook<input class="field" [(ngModel)]="newBookTitle" placeholder="Name" /></label>
        <button class="pill go" [disabled]="busy || !newBookTitle.trim()" (click)="createBook()">Create notebook</button>
      }
    } @else {
      <button class="pill" (click)="closeBook()">All notebooks</button>
      <h3>{{book.title}}</h3>
      @for (item of book.pages; track item.id) {
        <button class="row" (click)="openPage(item)"><span>{{item.title}}<small>Revision {{item.head}}</small></span></button>
      }
      @if (canWrite && !page) {<button class="pill go" (click)="newPage()">New page</button>}
      @if (page) {
        <div class="actions"><button class="pill" (click)="closePage()">Close page</button>
          @if (page.id) {<span class="sub">Revision {{base}} · {{page.actor||'New page'}}</span>}
        </div>
        <label>Page title<input class="field" [(ngModel)]="title" [readOnly]="!canWrite" /></label>
        <div class="toolbar" aria-label="Writing tools">
          <button class="pill" aria-label="Bold" [attr.aria-pressed]="editor?.isActive('bold')||false" [disabled]="!canWrite" (click)="editor?.chain().focus().toggleBold().run()"><b>B</b></button>
          <button class="pill" aria-label="Italic" [attr.aria-pressed]="editor?.isActive('italic')||false" [disabled]="!canWrite" (click)="editor?.chain().focus().toggleItalic().run()"><i>I</i></button>
          <button class="pill" aria-label="Heading" [attr.aria-pressed]="editor?.isActive('heading')||false" [disabled]="!canWrite" (click)="editor?.chain().focus().toggleHeading({level:2}).run()">H</button>
          <button class="pill" aria-label="Bullet list" [attr.aria-pressed]="editor?.isActive('bulletList')||false" [disabled]="!canWrite" (click)="editor?.chain().focus().toggleBulletList().run()">•</button>
        </div>
        @if (latest) {
          <p role="status">Another member saved revision {{latest.version}}. Your draft is still here.</p>
          <div class="revisions">Latest text: {{latestText}}</div>
          <button class="pill" (click)="useLatestBase()">Keep my draft and compare against revision {{latest.version}}</button>
          <button class="pill" (click)="useLatestContent()">Replace my draft with latest</button>
        }
        <button class="pill go" [disabled]="!canWrite || !device || busy || !title.trim() || !!latest" (click)="save()">{{busy?'Saving…':'Save page'}}</button>
      }
    }
    <div #surface class="surface" [hidden]="!page" aria-label="Notebook page"></div>
  `,
})
export class Notebooks implements AfterViewInit, OnChanges, OnDestroy {
  @Input({ required: true }) here: any
  @Input({ required: true }) device: string | null = null
  @Input() offline = false
  @ViewChild('surface', { static: true }) surface!: ElementRef<HTMLElement>
  private readonly cd = inject(ChangeDetectorRef)
  editor?: Editor
  books: any[] = []
  book: any = null
  page: any = null
  latest: any = null
  latestText = ''
  title = ''
  base = 0
  newBookTitle = ''
  problem = ''
  busy = false
  private key = ''
  private request = 0
  private grant = ''

  get canWrite() { return !this.offline && !this.here?.archived && this.here?.role !== 'viewer' }
  ngAfterViewInit() {
    this.editor = new Editor({
      element: this.surface.nativeElement,
      extensions: [StarterKit],
      content: empty(),
      editable: this.canWrite,
      editorProps: { attributes: { role: 'textbox', 'aria-label': 'Notebook page body' } },
    })
  }
  ngOnChanges() {
    const grant = [this.here?.id, this.here?.epoch, this.here?.role, this.here?.archived].join(':')
    this.editor?.setEditable(this.canWrite)
    if (grant === this.grant) return
    this.grant = grant
    const request = ++this.request
    this.book = null
    this.page = null
    this.problem = ''
    this.editor?.commands.setContent(empty())
    if (this.here?.id && this.here.role !== undefined)
      void this.load(request)
  }
  ngOnDestroy() { this.editor?.destroy() }
  private async load(request = this.request) {
    try {
      const books = await api('notebooks', { action: 'list', scope: this.here.id })
      if (request === this.request) { this.books = books; this.cd.markForCheck() }
    } catch (error) { if (request === this.request) this.fail(error) }
  }
  private fail(error: unknown) { this.problem = error instanceof Error ? error.message : 'Notebook request failed'; this.cd.markForCheck() }
  async createBook() {
    if (!this.canWrite || !this.device || this.busy) return
    this.busy = true
    try {
      const result = await api('notebooks', { action: 'create', scope: this.here.id, epoch: this.here.epoch,
        title: this.newBookTitle, device: this.device, key: this.key ||= crypto.randomUUID() })
      this.key = ''
      this.newBookTitle = ''
      await this.load()
      this.openBook(this.books.find((b) => b.id === result.id))
    } catch (error) { this.fail(error) }
    finally { this.busy = false; this.cd.markForCheck() }
  }
  openBook(book: any) { if (!book) return; this.book = book; this.closePage() }
  closeBook() { this.book = null; this.closePage() }
  closePage() { this.page = null; this.latest = null; this.key = ''; this.editor?.commands.setContent(empty()) }
  newPage() { this.page = {}; this.base = 0; this.title = ''; this.latest = null; this.editor?.commands.setContent(empty()); this.editor?.commands.focus() }
  async openPage(page: any) {
    try {
      const result = await api('notebooks', { action: 'read', scope: this.here.id, page: page.id })
      this.page = result
      this.title = result.title
      this.base = result.version
      this.latest = null
      this.editor?.commands.setContent(result.tree.doc)
    } catch (error) { this.fail(error) }
    finally { this.cd.markForCheck() }
  }
  async save() {
    if (!this.canWrite || !this.device || !this.book || !this.page || !this.editor || this.busy || this.latest) return
    this.busy = true
    try {
      const result = await api('notebooks', { action: 'save', scope: this.here.id, epoch: this.here.epoch,
        notebook: this.book.id, page: this.page.id ?? null, base: this.base,
        title: this.title, tree: { schema: 1, doc: this.editor.getJSON() },
        device: this.device, key: this.key ||= crypto.randomUUID() })
      this.key = ''
      await this.load()
      this.book = this.books.find((b) => b.id === this.book.id)
      await this.openPage({ id: result.id })
    } catch (error) {
      this.fail(error)
      if (this.page.id && this.problem.includes('Page changed')) {
        try {
          this.latest = await api('notebooks', { action: 'read', scope: this.here.id, page: this.page.id })
          this.latestText = this.latest.tree.doc.content?.map((n: any) => n.content?.map((t: any) => t.text || '').join('') || '').join('\n') || ''
        } catch (readError) { this.fail(readError) }
      }
    } finally { this.busy = false; this.cd.markForCheck() }
  }
  useLatestBase() { this.base = this.latest.version; this.latest = null; this.key = '' }
  useLatestContent() { this.base = this.latest.version; this.title = this.latest.title;
    this.editor?.commands.setContent(this.latest.tree.doc); this.latest = null; this.key = '' }
}
