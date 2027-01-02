export type PageInk = { origin: 'editor'; strokes: Record<string, any>[]; deleted: string[] }

type InkWasm = {
  default: () => Promise<unknown>
  finishStroke: (ink: string, points: Float64Array, tolerance: number) => string | undefined
  placedPoints: (stroke: string) => Float64Array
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
  private enabled = false
  private points: number[][] = []
  private pointer: number | null = null
  private ink: PageInk = blankInk()
  private rules?: InkWasm

  constructor(private readonly canvas: HTMLCanvasElement,
    private readonly changed: (ink: PageInk) => void,
    private readonly failed: (error: unknown) => void,
    private readonly recognize: (points: number[][]) => boolean) {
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

  setInk(ink: PageInk) { this.ink = structuredClone(ink); this.draw() }
  setEnabled(enabled: boolean) {
    this.enabled = enabled
    this.canvas.style.pointerEvents = enabled ? 'auto' : 'none'
    this.canvas.style.touchAction = enabled ? 'none' : 'auto'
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
    if (!this.enabled || !this.rules || this.pointer !== null) return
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
    if (event.pointerId !== this.pointer || !this.rules) return
    this.points.push(this.point(event))
    this.pointer = null
    try {
      if (!this.recognize(this.points)) {
        const flat = new Float64Array(this.points.flatMap((point) =>
          [point[0], point[1], point.length === 3 ? point[2] : NaN]))
        const stroke = this.rules.finishStroke(JSON.stringify({ color: '#222222', tone: 'text', width: 2.5 }),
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
        this.path(points, stroke.tone === 'text' ? color : stroke.color, stroke.width || 2.5)
      } catch (error) { this.failed(error); return }
    }
    if (this.points.length) {
      const points = new Float64Array(this.points.flatMap((point) => [point[0], point[1], NaN]))
      this.path(points, color, 2.5)
    }
  }
  private path(points: Float64Array, color: string, width: number) {
    if (points.length < 3) return
    this.context.beginPath()
    this.context.moveTo(points[0], points[1])
    for (let index = 3; index < points.length; index += 3)
      this.context.lineTo(points[index], points[index + 1])
    this.context.strokeStyle = color
    this.context.lineWidth = width
    this.context.lineCap = 'round'
    this.context.lineJoin = 'round'
    this.context.stroke()
  }
}
