export type PageInk = { origin: 'editor'; strokes: Record<string, any>[]; deleted: string[] }
export type InkTool = 'pen' | 'highlighter' | 'eraser' | null

type InkWasm = {
  default: () => Promise<unknown>
  finishStroke: (ink: string, points: Float64Array, tolerance: number) => string | undefined
  placedPoints: (stroke: string) => Float64Array
  erasedBy: (strokes: string, path: Float64Array, radius: number, step: number) => Uint32Array
  mergeStrokes: (input: string) => string
}

let modulePromise: Promise<InkWasm> | undefined
export function inkRules() {
  const source = '/ink.js'
  return modulePromise ||= import(source).then(async (module: InkWasm) => {
    await module.default()
    return module
  }).catch((error) => { modulePromise = undefined; throw error })
}

export const blankInk = (): PageInk => ({ origin: 'editor', strokes: [], deleted: [] })
export const pageInk = (ink?: Partial<PageInk>): PageInk => ink
  ? { origin: 'editor', strokes: ink.strokes ?? [], deleted: ink.deleted ?? [] }
  : blankInk()

export async function mergedInk(base: PageInk, mine: PageInk, theirs: PageInk): Promise<PageInk> {
  const rules = await inkRules()
  const result = JSON.parse(rules.mergeStrokes(JSON.stringify({
    base: base.strokes,
    mine: mine.strokes,
    theirs: theirs.strokes,
    mineDeleted: mine.deleted,
    theirsDeleted: theirs.deleted,
    onConflict: 'fail',
  })))
  if (!result.ok) throw new Error('Ink changed in both versions. Choose which strokes to keep before saving.')
  return { ...mine, strokes: result.strokes, deleted: result.deleted }
}

export class NotebookInkCanvas {
  private readonly context: CanvasRenderingContext2D
  private readonly observer: ResizeObserver
  private readonly theme: MutationObserver
  private tool: InkTool = null
  private points: number[][] = []
  private pointer: number | null = null
  private ink: PageInk = blankInk()
  private rules?: InkWasm
  private lastErase?: { before: PageInk; after: PageInk; text: boolean; undone: boolean }
  private restoring = false

  constructor(private readonly canvas: HTMLCanvasElement,
    private readonly changed: (ink: PageInk) => void,
    private readonly failed: (error: unknown) => void,
    private readonly recognize: (points: number[][]) => boolean,
    private readonly highlight: (points: number[][]) => boolean,
    private readonly eraseText: (points: number[][]) => boolean) {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser cannot draw notebook ink.')
    this.context = context
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(canvas.parentElement!)
    this.theme = new MutationObserver(() => this.draw())
    this.theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    canvas.addEventListener('pointerdown', this.down)
    canvas.addEventListener('pointermove', this.move)
    canvas.addEventListener('pointerup', this.up)
    canvas.addEventListener('pointercancel', this.cancel)
    void inkRules().then((rules) => { this.rules = rules; this.resize() }).catch(this.failed)
    this.resize()
  }

  setInk(ink: PageInk) { this.lastErase = undefined; this.ink = structuredClone(ink); this.draw() }
  invalidateEraseUndo() { if (!this.restoring) this.lastErase = undefined }
  restoreErase(redo: boolean, undoText: () => boolean, redoText: () => boolean): boolean {
    const action = this.lastErase
    if (!action || (redo ? !action.undone : action.undone)) return false
    this.restoring = true
    try {
      if (action.text && !(redo ? redoText() : undoText())) return false
      this.ink = structuredClone(redo ? action.after : action.before)
      action.undone = !redo
      this.changed(structuredClone(this.ink))
      this.draw()
      return true
    } finally { this.restoring = false }
  }
  setTool(tool: InkTool) {
    if (!tool && this.pointer !== null) {
      if (this.canvas.hasPointerCapture(this.pointer)) this.canvas.releasePointerCapture(this.pointer)
      this.pointer = null
      this.points = []
      this.draw()
    }
    this.tool = tool
    this.canvas.style.pointerEvents = tool ? 'auto' : 'none'
    this.canvas.style.touchAction = tool ? 'none' : 'auto'
  }
  dispose() {
    this.observer.disconnect()
    this.theme.disconnect()
    this.canvas.removeEventListener('pointerdown', this.down)
    this.canvas.removeEventListener('pointermove', this.move)
    this.canvas.removeEventListener('pointerup', this.up)
    this.canvas.removeEventListener('pointercancel', this.cancel)
  }

  private resize() {
    const paper = this.canvas.parentElement
    if (!paper) return
    const width = paper.clientWidth, height = Math.max(paper.scrollHeight, paper.clientHeight)
    const scale = devicePixelRatio || 1
    this.canvas.style.width = width + 'px'
    this.canvas.style.height = height + 'px'
    this.canvas.width = Math.ceil(width * scale)
    this.canvas.height = Math.ceil(height * scale)
    this.context.setTransform(scale, 0, 0, scale, 0, 0)
    this.draw()
  }

  private point(event: PointerEvent) {
    const bounds = this.canvas.getBoundingClientRect()
    const point = [event.clientX - bounds.left, event.clientY - bounds.top]
    if (event.pointerType === 'pen' && event.pressure > 0) point.push(event.pressure)
    return point
  }
  private down = (event: PointerEvent) => {
    if (!this.tool || !this.rules || this.pointer !== null) return
    event.preventDefault()
    this.pointer = event.pointerId
    this.points = [this.point(event)]
    this.canvas.setPointerCapture(event.pointerId)
  }
  private move = (event: PointerEvent) => {
    if (event.pointerId !== this.pointer) return
    this.points.push(this.point(event))
    this.draw()
  }
  private up = (event: PointerEvent) => {
    if (event.pointerId !== this.pointer || !this.rules || !this.tool) return
    this.points.push(this.point(event))
    this.pointer = null
    try {
      this.lastErase = undefined
      if (this.tool === 'eraser') {
        const before = structuredClone(this.ink)
        const text = this.eraseText(this.points)
        const path = new Float64Array(this.points.flatMap(([x, y]) => [x, y]))
        const touched = this.rules.erasedBy(JSON.stringify(this.ink.strokes), path, 10, 3)
        const deleted = new Set(this.ink.deleted)
        for (const index of touched) {
          const stroke = this.ink.strokes[index]
          if (stroke?.id) deleted.add(stroke.id)
        }
        if (deleted.size !== this.ink.deleted.length) {
          this.ink = { ...this.ink, deleted: [...deleted] }
          this.changed(structuredClone(this.ink))
        }
        if (text || deleted.size !== before.deleted.length)
          this.lastErase = { before, after: structuredClone(this.ink), text, undone: false }
      } else if (!(this.tool === 'highlighter'
        ? this.highlight(this.points) : this.recognize(this.points))) {
        const flat = new Float64Array(this.points.flatMap((point) =>
          [point[0], point[1], point.length === 3 ? point[2] : NaN]))
        const highlighter = this.tool === 'highlighter'
        const stroke = this.rules.finishStroke(JSON.stringify(highlighter
          ? { color: '#f5c400', tool: 'highlighter', width: 18 }
          : { color: '#222222', tone: 'text', width: 2.5 }),
          flat, 0.25)
        if (stroke) {
          this.ink = { ...this.ink, strokes: [...this.ink.strokes, JSON.parse(stroke)] }
          this.changed(structuredClone(this.ink))
        }
      }
    } catch (error) { this.failed(error) }
    this.points = []
    this.draw()
  }
  private cancel = (event: PointerEvent) => {
    if (event.pointerId !== this.pointer) return
    this.pointer = null
    this.points = []
    this.draw()
  }

  private draw() {
    const context = this.context
    const scale = devicePixelRatio || 1
    context.clearRect(0, 0, this.canvas.width / scale, this.canvas.height / scale)
    if (!this.rules) return
    const color = getComputedStyle(this.canvas).getPropertyValue('--ink').trim()
    const deleted = new Set(this.ink.deleted)
    for (const stroke of this.ink.strokes) {
      if (deleted.has(stroke.id)) continue
      try {
        const points = this.rules.placedPoints(JSON.stringify(stroke))
        this.path(points, stroke.tone === 'text' ? color : stroke.color,
          stroke.width || 2.5, stroke.tool === 'highlighter')
      } catch (error) { this.failed(error); return }
    }
    if (this.points.length) {
      const points = new Float64Array(this.points.flatMap((point) => [point[0], point[1], NaN]))
      this.path(points, this.tool === 'highlighter' ? '#f5c400' : color,
        this.tool === 'eraser' ? 20 : this.tool === 'highlighter' ? 18 : 2.5,
        this.tool !== 'pen')
    }
  }
  private path(points: Float64Array, color: string, width: number, translucent = false) {
    if (points.length < 3) return
    this.context.beginPath()
    this.context.moveTo(points[0], points[1])
    for (let index = 3; index < points.length; index += 3)
      this.context.lineTo(points[index], points[index + 1])
    this.context.strokeStyle = color
    const theme = document.documentElement.dataset['theme']
    const dark = theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
    this.context.globalAlpha = translucent ? (dark ? 0.5 : 0.36) : 1
    this.context.lineWidth = width
    this.context.lineCap = 'round'
    this.context.lineJoin = 'round'
    this.context.stroke()
    this.context.globalAlpha = 1
  }
}
