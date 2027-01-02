import { ChangeDetectorRef, Component, ElementRef, EventEmitter, HostListener, Input, OnChanges, OnDestroy, Output, ViewChild, inject } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Editor, Mark } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { api } from './delivery'
import { NotebookInkCanvas, blankInk, inkRules, mergedInk, pageInk, type InkTool, type PageInk } from './notebook-ink'
import { combinePage, readablePage } from './notebook-merge'
import { NotebookPresence } from './notebook-presence'
import { PaperRhythm } from './notebook-paper-rhythm'
import { DEFAULT_INK_COLOR, InkMark } from './notebook-text-ink/ink-mark'
import { NotebookTextInkOverlay } from './notebook-text-ink/overlay'
import { currentStyle, cycleStyleMenuKey, revealInkTool, styleLabel, textStyles } from './notebook-toolbar'

const empty = () => ({ type: 'doc', content: [{ type: 'paragraph' }] })
const Underline = Mark.create({ name: 'underline', parseHTML: () => [{ tag: 'u' }],
  renderHTML: () => ['u', 0] })

@Component({
  selector: 'jm-notebooks',
  imports: [FormsModule],
  styles: [`
    :host{display:block;max-width:850px;color:var(--ink);font:400 17px/26px Lato,Arial,sans-serif}
    .book-head{font:300 40px/44px Lato,Arial,sans-serif;margin:24px 0 8px}
    .book-meta{color:var(--i2);font-size:15px;margin:0 0 28px}
    .migration-action{display:grid;justify-items:start;gap:12px;margin:0 0 24px}
    .migration-action .book-meta{margin:0}
    .preview{display:block;width:100%;min-height:230px;text-align:left;padding:32px 36px;border:1px solid var(--line);border-radius:8px;color:var(--ink);background:repeating-linear-gradient(to bottom,transparent 0 25px,color-mix(in srgb,var(--ink) 7.5%,transparent) 25px 26px);background-color:var(--base)}
    .preview strong{display:block;font:300 28px/34px Lato,Arial,sans-serif;margin-bottom:20px}
    .preview small{font:400 17px/26px Lato,Arial,sans-serif;color:var(--i2)}
    .page-shell{position:fixed;inset:0;z-index:110;background:var(--base);color:var(--ink);padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
    .page-scroll{height:100%;overflow:auto;overscroll-behavior:contain;padding:32px 0 108px;scrollbar-width:none}
    .page-paper{position:relative;width:min(800px,100%);min-height:100%;margin:auto;padding:0 24px}
    .ink-canvas{position:absolute;top:0;left:0;z-index:2;pointer-events:none}
    .page-head{min-height:26px;margin-bottom:24px;padding:0;background:transparent}
    .page-signpost{color:var(--ink);font:400 17px/22px Lato,Arial,sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .page-signpost button{display:block;width:100%;min-height:44px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;font:inherit}
    .page-title{display:block;width:100%;min-height:44px;border:0;background:transparent;color:var(--ink);font:inherit}
    .page-title:focus-visible,.page-signpost button:focus-visible,.surface:focus-within{outline:2px solid var(--active);outline-offset:2px}
    .page-state{display:flex;align-items:center;gap:8px;margin-top:2px;color:var(--i2);font:400 15px/21px Lato,Arial,sans-serif}
    .page-state:before{content:'';width:7px;height:7px;border-radius:50%;background:var(--done)}
    .page-state.unsaved:before{background:var(--changed)}
    .surface{position:relative;min-height:calc(100dvh - 210px);background:repeating-linear-gradient(to bottom,transparent 0 25px,color-mix(in srgb,var(--ink) 7.5%,transparent) 25px 26px)}
    .surface .ProseMirror{position:relative;z-index:1;min-height:calc(100dvh - 300px);outline:none;white-space:pre-wrap;overflow-wrap:anywhere;font:400 17px/26px Lato,Arial,sans-serif}
    .surface .ProseMirror>*+*{margin-top:26px}
    .surface .ProseMirror p{margin:0}
    .surface .ProseMirror p+p{margin-top:0}
    .surface .ProseMirror :is(h1,h2,h3){font-weight:700;margin:24px 0 0;letter-spacing:0}
    .surface .ProseMirror h1{font-size:30px;line-height:36px}
    .surface .ProseMirror h2{font-size:24px;line-height:30px}
    .surface .ProseMirror h3{font-size:20px;line-height:26px}
    .surface .ProseMirror :is(ul,ol){padding-left:1.5em}
    .surface .ProseMirror ul{list-style:disc}.surface .ProseMirror ol{list-style:decimal}
    .surface .ProseMirror li{display:list-item}
    .page-close,.page-more{position:fixed;top:calc(12px + env(safe-area-inset-top));z-index:112;width:44px;height:44px;background:transparent;color:var(--ink);font-size:20px}
    .page-close{right:calc(16px + env(safe-area-inset-right))}
    .page-more{right:calc(68px + env(safe-area-inset-right));font-size:15px}
    .page-foot{position:fixed;left:0;right:0;bottom:calc(24px + env(safe-area-inset-bottom));z-index:112;display:flex;justify-content:center;align-items:center;pointer-events:none}
    .toolbar{display:flex;align-items:center;max-width:calc(100% - 24px);height:52px;padding:0 4px;border:1px solid var(--line);border-radius:14px;background:var(--base);pointer-events:auto}
    .toolbar-tools{display:flex;min-width:0;overflow-x:auto;scrollbar-width:none}.toolbar-tools::-webkit-scrollbar{display:none}
    .toolbar button{flex:none;min-width:44px;height:44px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--i2);font:400 15px/20px Lato,Arial,sans-serif}
    .toolbar button[aria-pressed=true]{color:var(--ink);box-shadow:inset 0 -2px var(--active)}
    .toolbar button:focus-visible,.page-close:focus-visible,.page-more:focus-visible{outline:2px solid var(--active)}
    .toolbar .save-page{color:var(--ink);border-left:1px solid var(--line);border-radius:0;background:var(--base)}
    .style-menu{position:absolute;bottom:60px;left:max(12px,env(safe-area-inset-left));z-index:114;width:220px;max-height:min(60dvh,420px);overflow:auto;padding:8px;border:1px solid var(--line);border-radius:14px;background:var(--float);box-shadow:0 8px 28px color-mix(in srgb,var(--ink) 12%,transparent);pointer-events:auto}
    .style-menu button{display:block;width:100%;min-height:44px;padding:8px 12px;text-align:left;border-radius:8px;color:var(--ink)}
    .style-menu button[aria-checked=true]{background:var(--side)}
    .style-menu button:focus-visible{outline:2px solid var(--active)}
    .history-panel{position:fixed;right:16px;top:68px;z-index:113;width:min(360px,calc(100vw - 32px));max-height:65vh;overflow:auto;padding:16px;border:1px solid var(--line);border-radius:14px;background:var(--float)}
    .history-panel .row{width:100%}
    .revisions{white-space:pre-wrap;background:var(--side);padding:16px;max-height:200px;overflow:auto}
    .collision{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:12px 0}
    .collision h3{font:700 13px/16px Lato,Arial,sans-serif;margin-bottom:8px}
    .collision pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow:auto;padding:12px;background:var(--side);font:400 15px/21px Lato,Arial,sans-serif}
    @media(max-width:699px){.collision{grid-template-columns:1fr}}
    @media(max-width:560px){.page-scroll{padding-top:16px}.page-paper{width:100%;padding:0 16px}.page-foot{justify-content:flex-start;padding-left:calc(12px + env(safe-area-inset-left))}.page-head{padding-right:104px}}
  `],
  template: `
    @if (problem) {<p role="alert">{{problem}}</p>}
    @if (!book) {
      @if (here.role==='owner' && readyLegacy) {
        <div class="migration-action">
          <p class="book-meta">Documents: {{newLegacy}} to import · {{appendableLegacy}} to update. Originals stay readable.</p>
          <button class="pill" [disabled]="busy || !device" (click)="migrate()">{{newLegacy ? appendableLegacy ? 'Import and update documents' : 'Import documents' : 'Update imported documents'}}</button>
        </div>
      }
      @if (here.role==='owner' && blockedLegacy) {
        <p role="status">{{blockedLegacy}} {{blockedLegacy===1?'document needs':'documents need'}} review before import.</p>
      }
      <label>Search pages<input class="field" [(ngModel)]="query" (keydown.enter)="search()" /></label>
      <button class="pill" [disabled]="!query.trim()" (click)="search()">Search</button>
      @for (result of results; track result.id) {
        <button class="row" (click)="openResult(result)"><span>{{result.title}}<small>{{result.excerpt}}</small></span></button>
      }
      @for (item of books; track item.id) {
        <button class="row" (click)="openBook(item)"><span>{{item.title}}<small>{{item.pages.length}} pages</small></span></button>
      }
      @if (canWrite) {
        <label>New notebook<input class="field" [(ngModel)]="newBookTitle" placeholder="Name" /></label>
        <button class="pill go" [disabled]="busy || !newBookTitle.trim()" (click)="createBook()">Create notebook</button>
      }
    } @else if (!page) {
      <button class="pill" (click)="closeBook()">All notebooks</button>
      <h2 class="book-head">{{book.title}}</h2>
      <p class="book-meta">{{book.pages.length}} {{book.pages.length===1?'page':'pages'}}</p>
      @if (book.pages[0]; as first) {
        <button class="preview" (click)="openPage(first)"><strong>{{first.title}}</strong><small>{{first.excerpt}}</small></button>
      }
      @for (item of book.pages.slice(1); track item.id) {
        <button class="row" (click)="openPage(item)"><span>{{item.title}}<small>Revision {{item.head}}</small></span></button>
      }
      @if (canWrite) {<button class="pill" (click)="newPage()">New page</button>}
    }
    @if (page) {
      <section #pageShell class="page-shell" role="dialog" aria-modal="true" aria-label="Notebook page">
        <button class="page-close" aria-label="Close page" (click)="closePage()">×</button>
        @if (versions.length>1) {<button class="page-more" aria-label="Revision history" [attr.aria-expanded]="showVersions" (click)="showVersions=!showVersions">···</button>}
        @if (showVersions) {
          <div class="history-panel" aria-label="Revision history">
            <h3>Revision history</h3>
            @for (revision of versions; track revision.version) {
              <button class="row" (click)="openPage(page,revision.version)"><span>Revision {{revision.version}} · {{revision.title}}<small>{{revision.author}}</small></span></button>
            }
          </div>
        }
        <div class="page-scroll">
          <div class="page-paper">
            <header class="page-head">
              @if (titleEditing && canEditPage) {
                <h1 class="page-signpost">Write:<input #titleInput class="page-title" aria-label="Page title" placeholder="Untitled page" [(ngModel)]="title" (ngModelChange)="syncPresence()" (blur)="titleEditing=false" /></h1>
              } @else {
                <h1 class="page-signpost">
                  @if (canEditPage) {<button aria-label="Rename page" (click)="editTitle()">Write: {{title||'Untitled page'}}</button>}
                  @else {Write: {{title||'Untitled page'}}}
                </h1>
              }
              <p class="page-state" [class.unsaved]="dirty" role="status" [attr.aria-label]="dirty?'Unsaved changes':page.id?'Saved revision '+page.version+' of '+page.head:'Saved'">{{dirty?'Unsaved changes':'Saved'}}</p>
              @if(page.id && !historical && !page.removed){<button class="pill" [disabled]="dirty || offline" (click)="askPage.emit({id:page.id,head:page.head,title})">Ask about saved page text</button>}
              @if (peerEditors.length) {<p role="status">{{peerEditors.join(', ')}} {{peerEditors.length===1?'is':'are'}} editing</p>}
            </header>
            @if (page.source_document) {<p role="status">Imported from Documents · Read-only during migration</p>}
            @if (page.removed) {<p role="status">Content removed from the original document</p>}
            @if (historical) {
              <p role="status">Viewing an earlier revision. Restoring creates a new revision and keeps the full history.</p>
              @if (canWrite && !page.source_document && !page.removed) {<button class="pill" [disabled]="busy" (click)="restore()">Restore revision {{page.version}}</button>}
            }
            @if (latest) {
              <p role="status">Another member saved revision {{latest.version}}. Both versions are preserved below.</p>
              <div class="collision" role="region" aria-label="Compare page versions">
                <section><h3>Latest · {{latest.title}}</h3><pre>{{latestText}}</pre></section>
                <section><h3>Your draft · {{title}}</h3><pre>{{draftText}}</pre></section>
              </div>
              <button class="pill" (click)="combineWithLatest()">Combine both versions for review</button>
              <button class="pill" (click)="useLatestContent()">Discard my draft and use latest</button>
            }
            @if (mergeNotice) {<p role="status">{{mergeNotice}}</p>}
            @if (confirmDiscard) {
              <p role="alert">This page has unsaved changes.</p>
              <button class="pill" (click)="confirmDiscard=false">Keep editing</button>
              <button class="pill" (click)="closePage(true)">Discard draft</button>
            }
            <div #surface class="surface" data-paper="lined"></div>
            <canvas #inkCanvas class="ink-canvas" aria-label="Notebook ink canvas"></canvas>
          </div>
        </div>
        <div class="page-foot">
          @if(showStyles){<div #styleMenu class="style-menu" role="menu" aria-label="Text style" (keydown)="styleKey($event)" (keydown.escape)="closeStyles($event)">
            @for(style of textStyles;track style.id){<button role="menuitemradio" [attr.aria-checked]="currentStyle===style.id" (mousedown)="$event.preventDefault()" (click)="chooseStyle(style.id)">{{style.label}}</button>}
          </div>}
          <div class="toolbar" role="toolbar" aria-label="Writing tools">
            <div #toolbarTools class="toolbar-tools">
            <button #styleTrigger aria-label="Text style" aria-haspopup="menu" [attr.aria-expanded]="showStyles" [disabled]="!canEditPage" (mousedown)="$event.preventDefault()" (click)="toggleStyles()">{{styleLabel}}⌄</button>
            <button aria-label="Bold" [attr.aria-pressed]="editor?.isActive('bold')||false" [disabled]="!canEditPage" (click)="editor?.chain().focus().toggleBold().run()"><b>B</b></button>
            <button aria-label="Italic" [attr.aria-pressed]="editor?.isActive('italic')||false" [disabled]="!canEditPage" (click)="editor?.chain().focus().toggleItalic().run()"><i>I</i></button>
            <button aria-label="Underline" [attr.aria-pressed]="editor?.isActive('underline')||false" [disabled]="!canEditPage" (click)="editor?.chain().focus().toggleMark('underline').run()"><u>U</u></button>
            <button aria-label="Bullet list" [attr.aria-pressed]="editor?.isActive('bulletList')||false" [disabled]="!canEditPage" (click)="editor?.chain().focus().toggleBulletList().run()">☷</button>
            <button data-ink-tool="pen" aria-label="Pen" title="Pen: write on top of the page" [attr.aria-pressed]="inkTool==='pen'" [disabled]="!canEditPage" (click)="chooseInkTool('pen')">✎</button>
            <button data-ink-tool="highlighter" aria-label="Highlighter" title="Highlighter" [attr.aria-pressed]="inkTool==='highlighter'" [disabled]="!canEditPage" (click)="chooseInkTool('highlighter')"><svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M2 14.5h12" stroke="#f5c400" stroke-width="2.5" stroke-linecap="round"/><path d="M10 1.5l3 3-5.5 5.5H4.5V7z M4.5 10l-1.5 2h3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></button>
            @if (inkTool) {<button data-ink-tool="eraser" aria-label="Eraser" title="Eraser: removes ink it touches" [attr.aria-pressed]="inkTool==='eraser'" [disabled]="!canEditPage" (click)="chooseInkTool('eraser')"><svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M9.5 2.5l4 4-6.5 6.5H4l-2-2a1 1 0 010-1.4z M6 6l4 4 M8 13h6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></button>}
            <button aria-label="Circle selected words" [disabled]="!canEditPage || !editor || editor.state.selection.empty" (click)="editor?.chain().focus().setInkMark({shape:'circle',color:inkColor}).run()">◯</button>
            </div>
            @if (!historical && !page.source_document) {<button class="save-page" aria-label="Save page" [disabled]="!canEditPage || !device || busy || !title.trim() || !!latest" (click)="save()">{{busy?'Saving…':'Save'}}</button>}
          </div>
        </div>
      </section>
    }
  `,
})
export class Notebooks implements OnChanges, OnDestroy {
  @Output() askPage = new EventEmitter<{ id: string; head: number; title: string }>()
  @Input({ required: true }) here: any
  @Input({ required: true }) device: string | null = null
  @Input() offline = false
  @Input() notebookVersion = 0
  @Input() editing: Record<string, string[]> = {}
  @ViewChild('surface') set surface(host: ElementRef<HTMLElement> | undefined) {
    if (!host) { this.textInk?.dispose(); this.textInk = undefined; this.editor?.destroy(); this.editor = undefined; return }
    if (this.editor) return
    this.editor = new Editor({
      element: host.nativeElement,
      extensions: [StarterKit, Underline, PaperRhythm, InkMark],
      content: this.page?.tree?.doc ?? empty(),
      editable: this.canEditPage,
      onUpdate: () => { this.inkLayer?.invalidateEraseUndo(); this.syncPresence(); this.cd.markForCheck() },
      onSelectionUpdate: () => this.cd.markForCheck(),
      editorProps: { attributes: { role: 'textbox', 'aria-label': 'Notebook page body' } },
    })
    this.textInk = new NotebookTextInkOverlay(this.editor, host.nativeElement)
    this.markSaved()
    queueMicrotask(() => this.titleInput?.nativeElement.focus())
  }
  pageShell?: ElementRef<HTMLElement>
  @ViewChild('pageShell') set shell(host: ElementRef<HTMLElement> | undefined) {
    this.pageShell?.nativeElement.removeEventListener('keydown', this.shellKey, true)
    this.pageShell = host
    host?.nativeElement.addEventListener('keydown', this.shellKey, true)
  }
  private shellKey = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() === 'z' && (event.metaKey || event.ctrlKey) && !event.altKey &&
      this.canEditPage && this.inkLayer?.restoreErase(event.shiftKey,
        () => this.editor?.commands.undo() ?? false, () => this.editor?.commands.redo() ?? false)) {
      event.preventDefault(); event.stopImmediatePropagation(); return
    }
    if (event.key !== 'Escape' || this.showStyles) return
    event.preventDefault()
    event.stopImmediatePropagation()
    this.closePage()
  }
  @ViewChild('styleMenu') styleMenu?: ElementRef<HTMLElement>
  @ViewChild('styleTrigger') styleTrigger?: ElementRef<HTMLElement>
  @ViewChild('toolbarTools') toolbarTools?: ElementRef<HTMLElement>
  @ViewChild('titleInput') titleInput?: ElementRef<HTMLInputElement>
  @ViewChild('inkCanvas') set inkCanvas(host: ElementRef<HTMLCanvasElement> | undefined) {
    this.inkLayer?.dispose()
    this.inkLayer = host ? new NotebookInkCanvas(host.nativeElement,
      (ink) => { this.inkData = ink; this.syncPresence(); this.cd.markForCheck() },
      (error) => this.fail(error),
      (points) => this.textInk?.recognize(points) ?? false,
      (points) => this.textInk?.highlight(points) ?? false,
      (points) => this.textInk?.erase(points) ?? false) : undefined
    this.inkLayer?.setInk(this.inkData)
    this.inkLayer?.setTool(this.canEditPage ? this.inkTool : null)
  }
  private readonly cd = inject(ChangeDetectorRef)
  editor?: Editor
  readonly inkColor = DEFAULT_INK_COLOR
  private textInk?: NotebookTextInkOverlay
  private inkLayer?: NotebookInkCanvas
  private readonly presence = new NotebookPresence()
  inkData: PageInk = blankInk()
  inkTool: InkTool = null
  books: any[] = []
  legacy: { document: string; title: string; status: string }[] = []
  book: any = null
  page: any = null
  latest: any = null
  latestText = ''
  draftText = ''
  mergeNotice = ''
  title = ''
  titleEditing = false
  base = 0
  newBookTitle = ''
  query = ''
  results: any[] = []
  versions: any[] = []
  showVersions = false
  showStyles = false
  readonly textStyles = textStyles
  get currentStyle() { return currentStyle(this.editor) }
  get styleLabel() { return styleLabel(this.currentStyle) }
  toggleStyles() {
    this.showStyles = !this.showStyles
    this.cd.detectChanges()
    if (this.showStyles) this.styleMenu?.nativeElement.querySelector('button')?.focus()
  }
  closeStyles(event: Event) {
    event.preventDefault()
    event.stopPropagation()
    this.showStyles = false
    this.editor?.commands.focus()
    this.cd.markForCheck()
  }
  styleKey(event: KeyboardEvent) { cycleStyleMenuKey(this.styleMenu?.nativeElement, event) }
  @HostListener('document:pointerdown', ['$event']) styleOutside(event: PointerEvent) {
    if (!this.showStyles) return
    const target = event.target as Node
    if (this.styleMenu?.nativeElement.contains(target) ||
      this.styleTrigger?.nativeElement.contains(target)) return
    this.showStyles = false
    this.cd.markForCheck()
  }
  chooseStyle(style: string) {
    const chain = this.editor?.chain().focus()
    if (!chain) return
    if (style === 'paragraph') chain.setParagraph().run()
    else if (/^h[1-3]$/.test(style)) chain.setHeading({ level: Number(style[1]) as 1 | 2 | 3 }).run()
    else if (style === 'quote') chain.toggleBlockquote().run()
    else if (style === 'code') chain.toggleCodeBlock().run()
    else if (style === 'numbered') chain.toggleOrderedList().run()
    this.showStyles = false
    this.cd.markForCheck()
  }
  problem = ''
  busy = false
  confirmDiscard = false
  private saved = ''
  private key = ''
  private request = 0
  private grant = ''
  private seenVersion = 0

  get canWrite() { return !this.offline && !this.here?.archived && this.here?.role !== 'viewer' }
  get canEditPage() { return this.canWrite && !this.historical && !this.page?.source_document && !this.page?.removed }
  get newLegacy() { return this.legacy.filter((entry) => entry.status === 'ready').length }
  get appendableLegacy() { return this.legacy.filter((entry) => entry.status === 'appendable').length }
  get readyLegacy() { return this.newLegacy + this.appendableLegacy }
  get blockedLegacy() { return this.legacy.filter((entry) =>
    entry.status === 'changed' || entry.status === 'unavailable' || entry.status === 'too-large').length }
  get historical() { return this.page?.version && this.page.version < this.page.head }
  get dirty() { return !!this.page && this.signature() !== this.saved }
  get peerEditors() { return this.editing?.[this.page?.id] ?? [] }
  syncPresence() {
    this.presence.update(this.page?.id && this.canEditPage && this.dirty && this.device &&
      !this.offline && !document.hidden
      ? { device: this.device, space: this.here.id, page: this.page.id, epoch: this.here.epoch }
      : undefined)
  }
  @HostListener('document:visibilitychange') onVisibility() { this.syncPresence() }
  editTitle() {
    if (!this.canEditPage) return
    this.titleEditing = true
    this.cd.detectChanges()
    this.titleInput?.nativeElement.focus()
  }
  private signature() { return JSON.stringify({ title: this.title, doc: this.editor?.getJSON() ?? empty(), ink: this.inkData }) }
  private markSaved() { this.saved = this.signature() }
  @HostListener('document:keydown', ['$event']) onKeydown(event: KeyboardEvent) {
    if (!this.page || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (this.showStyles) { this.showStyles = false; this.cd.markForCheck() }
      else this.closePage()
      return
    }
    if (event.key !== 'Tab' || !this.pageShell) return
    const items = Array.from(this.pageShell.nativeElement.querySelectorAll<HTMLElement>(
      'button:not(:disabled),input:not(:disabled),[contenteditable="true"]'))
    if (!items.length) return
    const first = items[0], last = items[items.length - 1]
    if (event.shiftKey && (document.activeElement === first || !this.pageShell.nativeElement.contains(document.activeElement))) {
      event.preventDefault(); last.focus()
    } else if (!event.shiftKey && (document.activeElement === last || !this.pageShell.nativeElement.contains(document.activeElement))) {
      event.preventDefault(); first.focus()
    }
  }
  ngOnChanges() {
    const grant = [this.here?.id, this.here?.epoch, this.here?.role, this.here?.archived].join(':')
    const grantChanged = grant !== this.grant
    const versionChanged = this.notebookVersion !== this.seenVersion
    this.seenVersion = this.notebookVersion
    this.editor?.setEditable(this.canEditPage)
    this.inkLayer?.setTool(this.canEditPage ? this.inkTool : null)
    if (!grantChanged && !versionChanged) { this.syncPresence(); return }
    this.grant = grant
    const request = ++this.request
    if (grantChanged) {
      this.presence.stop()
      this.book = null
      this.page = null
      this.titleEditing = false
      this.problem = ''
      this.confirmDiscard = false
    }
    this.syncPresence()
    this.cd.markForCheck()
    if (this.here?.id && this.here.role !== undefined)
      void this.load(request, !grantChanged)
  }
  ngOnDestroy() {
    this.pageShell?.nativeElement.removeEventListener('keydown', this.shellKey, true)
    this.textInk?.dispose(); this.editor?.destroy(); this.inkLayer?.dispose(); this.presence.stop()
  }
  private async load(request = this.request, checkPage = false) {
    try {
      const books = await api('notebooks', { action: 'list', scope: this.here.id, epoch: this.here.epoch })
      const legacy = this.here.role === 'owner'
        ? await api('notebooks', { action: 'inspect-migration', scope: this.here.id, epoch: this.here.epoch })
        : []
      if (request !== this.request) return
      this.books = books
      this.legacy = legacy
      if (this.book) this.book = books.find((book: any) => book.id === this.book.id) ?? null
      const page = this.page
      const current = checkPage && page?.id && this.book?.pages.find((item: any) => item.id === page.id)
      if (current && current.head > this.base) {
        if (this.dirty) {
          const latest = await api('notebooks', { action: 'read', scope: this.here.id,
            epoch: this.here.epoch, page: page.id })
          if (request !== this.request || this.page?.id !== page.id) return
          this.latest = latest
          this.latestText = readablePage(latest.tree.doc)
          this.draftText = this.editor?.getText() ?? ''
        } else await this.openPage(page)
      }
      this.cd.markForCheck()
    } catch (error) { if (request === this.request) this.fail(error) }
  }
  private fail(error: unknown) { this.problem = error instanceof Error ? error.message : 'Notebook request failed'; this.cd.markForCheck() }
  async migrate() {
    if (this.here.role !== 'owner' || !this.device || !this.readyLegacy || this.busy) return
    this.busy = true
    try {
      await api('notebooks', { action: 'migrate', scope: this.here.id, epoch: this.here.epoch,
        device: this.device, key: this.key ||= crypto.randomUUID() })
      this.key = ''
      await this.load()
    } catch (error) { this.fail(error) }
    finally { this.busy = false; this.cd.markForCheck() }
  }
  async createBook() {
    if (!this.canWrite || !this.device || this.busy) return
    this.busy = true
    try {
      const title = this.newBookTitle
      const result = await api('notebooks', { action: 'create', scope: this.here.id, epoch: this.here.epoch,
        title, device: this.device, key: this.key ||= crypto.randomUUID() })
      this.key = ''
      this.newBookTitle = ''
      this.openBook({ id: result.id, title, pages: [] })
      await this.load()
    } catch (error) { this.fail(error) }
    finally { this.busy = false; this.cd.markForCheck() }
  }
  openBook(book: any) { if (!book) return; this.book = book; this.closePage() }
  closeBook() { this.book = null; this.closePage() }
  closePage(force = false) { if (this.dirty && !force) { this.confirmDiscard = true; this.cd.markForCheck(); return }
    this.presence.stop()
    this.page = null; this.latest = null; this.versions = []; this.showVersions = false; this.showStyles = false; this.key = '';
    this.mergeNotice = ''
    this.confirmDiscard = false; this.cd.markForCheck() }
  newPage() { this.page = {}; this.base = 0; this.title = ''; this.titleEditing = true; this.latest = null;
    this.mergeNotice = ''
    this.presence.stop()
    this.inkData = blankInk(); this.inkLayer?.setInk(this.inkData)
    this.inkLayer?.setTool(this.canEditPage ? this.inkTool : null)
    this.editor?.commands.setContent(empty()); this.editor?.commands.focus() }
  async openPage(page: any, version?: number) {
    try {
      const result = await api('notebooks', { action: 'read', scope: this.here.id,
        epoch: this.here.epoch, page: page.id, version })
      this.page = result
      this.showVersions = false
      this.title = result.title
      this.titleEditing = false
      this.base = result.head
      this.latest = null
      this.mergeNotice = ''
      this.inkData = pageInk(result.tree.ink)
      this.inkLayer?.setInk(this.inkData)
      this.editor?.commands.setContent(result.tree.doc)
      if (this.editor) this.markSaved()
      this.syncPresence()
      this.confirmDiscard = false
      this.editor?.setEditable(this.canEditPage)
      this.inkLayer?.setTool(this.canEditPage ? this.inkTool : null)
      this.versions = await api('notebooks', { action: 'versions', scope: this.here.id,
        epoch: this.here.epoch, page: page.id })
    } catch (error) { this.fail(error) }
    finally { this.cd.markForCheck() }
  }
  async search() {
    try { this.results = await api('notebooks', { action: 'search', scope: this.here.id,
      epoch: this.here.epoch, query: this.query }) }
    catch (error) { this.fail(error) }
    finally { this.cd.markForCheck() }
  }
  async openResult(result: any) {
    this.openBook(this.books.find((b) => b.id === result.notebook))
    await this.openPage(result)
  }
  async save() {
    if (!this.canEditPage || !this.device || !this.book || !this.page || !this.editor || this.busy || this.latest) return
    this.busy = true
    try {
      const result = await api('notebooks', { action: 'save', scope: this.here.id, epoch: this.here.epoch,
        notebook: this.book.id, page: this.page.id ?? null, base: this.base,
        title: this.title, tree: { schema: 1, doc: this.editor.getJSON(), ink: this.inkData },
        device: this.device, key: this.key ||= crypto.randomUUID() })
      this.key = ''
      await this.load()
      this.book = this.books.find((b) => b.id === this.book.id) ?? this.book
      await this.openPage({ id: result.id })
    } catch (error) {
      this.fail(error)
      if (this.page.id && this.problem.includes('Page changed')) {
        try {
          this.latest = await api('notebooks', { action: 'read', scope: this.here.id,
            epoch: this.here.epoch, page: this.page.id })
          this.latestText = readablePage(this.latest.tree.doc)
          this.draftText = this.editor?.getText() ?? ''
        } catch (readError) { this.fail(readError) }
      }
    } finally { this.busy = false; this.cd.markForCheck() }
  }
  async combineWithLatest() {
    try {
      const combined = combinePage(
        { title: this.page.title, doc: this.page.tree.doc },
        { title: this.title, doc: this.editor!.getJSON() },
        { title: this.latest.title, doc: this.latest.tree.doc })
      const baseline = pageInk(this.page.tree.ink)
      this.inkData = await mergedInk(baseline, this.inkData, pageInk(this.latest.tree.ink))
      this.inkLayer?.setInk(this.inkData)
      this.syncPresence()
      this.title = combined.title
      this.editor?.commands.setContent(combined.doc)
      this.mergeNotice = combined.needsReview
        ? 'Both versions are in the page. Review and remove duplicate passages before saving.'
        : 'Text and ink are combined. Review before saving.'
      this.base = this.latest.version
      this.page = this.latest
      this.latest = null; this.key = ''; this.problem = ''
      this.syncPresence()
    } catch (error) { this.fail(error) }
    this.cd.markForCheck()
  }
  useLatestContent() { this.base = this.latest.version; this.title = this.latest.title;
    this.editor?.commands.setContent(this.latest.tree.doc); this.inkData = pageInk(this.latest.tree.ink)
    this.page = this.latest
    this.inkLayer?.setInk(this.inkData); this.latest = null; this.key = ''; this.problem = '';
    this.mergeNotice = ''; this.markSaved(); this.syncPresence() }
  async chooseInkTool(tool: Exclude<InkTool, null>) {
    if (!this.canEditPage) return
    try {
      await inkRules()
      this.inkTool = this.inkTool === tool ? null : tool
      this.inkLayer?.setTool(this.inkTool)
      this.cd.detectChanges()
      revealInkTool(this.toolbarTools?.nativeElement, tool)
    } catch (error) { this.fail(error) }
  }
  @HostListener('window:resize') onResize() {
    if (this.inkTool) requestAnimationFrame(() => {
      if (this.inkTool) revealInkTool(this.toolbarTools?.nativeElement, this.inkTool)
    })
  }
  async restore() {
    if (!this.canWrite || !this.device || !this.historical || this.page.source_document || this.busy) return
    this.busy = true
    try {
      const result = await api('notebooks', { action: 'restore', scope: this.here.id, epoch: this.here.epoch,
        page: this.page.id, from: this.page.version, base: this.page.head,
        device: this.device, key: this.key ||= crypto.randomUUID() })
      this.key = ''
      await this.load()
      this.book = this.books.find((b) => b.id === this.book.id)
      await this.openPage({ id: result.id })
    } catch (error) { this.fail(error) }
    finally { this.busy = false; this.cd.markForCheck() }
  }
}
