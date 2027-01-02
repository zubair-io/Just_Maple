import type { Editor } from '@tiptap/core'
import type { Mark } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import { boundsOf, hashSeed, lineBoxes, shapePath, wordRuns, type Box } from './ink-geometry'
import { DEFAULT_INK_COLOR, safeInkColor, safeInkShape } from './ink-mark'
import { bandCovers, coveredRanges, densify } from './highlight'
import { recogniseStroke, type WordBox } from './ink-recogniser'
import { inkWords } from './ink-words'

const svg = 'http://www.w3.org/2000/svg'
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

type InkRange = { from: number; to: number; mark: Mark }

function inkRanges(editor: Editor): InkRange[] {
  const ranges: InkRange[] = []
  const open: InkRange[] = []
  editor.state.doc.descendants((node, position) => {
    if (!node.isText) return true
    const end = position + node.nodeSize
    for (const mark of node.marks) {
      if (mark.type.name !== 'inkMark') continue
      const current = open.find((range) => range.to === position && range.mark.eq(mark))
      if (current) current.to = end
      else {
        const range = { from: position, to: end, mark }
        open.push(range)
        ranges.push(range)
      }
    }
    return false
  })
  return ranges
}

function wordRects(editor: Editor, from: number, to: number): DOMRect[] {
  const rects: DOMRect[] = []
  const view = editor.view
  view.state.doc.nodesBetween(from, to, (node, position) => {
    if (!node.isText) return true
    const start = Math.max(from, position)
    const end = Math.min(to, position + node.nodeSize)
    for (const run of wordRuns(node.text!.slice(start - position, end - position), start)) {
      const first = view.domAtPos(run.from)
      const last = view.domAtPos(run.to)
      const range = document.createRange()
      range.setStart(first.node, first.offset)
      range.setEnd(last.node, last.offset)
      rects.push(...range.getClientRects())
    }
    return false
  })
  return rects
}

function layer(level: number) {
  const element = document.createElementNS(svg, 'svg')
  element.setAttribute('aria-hidden', 'true')
  Object.assign(element.style, { position: 'absolute', inset: '0', width: '100%',
    height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex: String(level) })
  return element
}

export class NotebookTextInkOverlay {
  private readonly under = layer(0)
  private readonly over = layer(2)
  private readonly observer: ResizeObserver
  private frame = 0
  private disposed = false
  private readonly onTransaction = () => this.schedule()

  constructor(private readonly editor: Editor, private readonly surface: HTMLElement) {
    surface.append(this.under, this.over)
    this.observer = new ResizeObserver(() => this.schedule())
    this.observer.observe(surface)
    this.observer.observe(editor.view.dom)
    editor.on('transaction', this.onTransaction)
    void document.fonts.ready.then(() => this.schedule())
    this.schedule()
  }

  private schedule() {
    if (!this.frame && !this.disposed) this.frame = requestAnimationFrame(() => this.draw())
  }

  private draw() {
    this.frame = 0
    if (this.disposed || !this.surface.isConnected) return
    this.under.replaceChildren()
    this.over.replaceChildren()
    const origin = this.surface.getBoundingClientRect()
    for (const range of inkRanges(this.editor)) {
      const shape = safeInkShape(range.mark.attrs['shape'])
      const color = safeInkColor(range.mark.attrs['color'])
      const boxes = lineBoxes(wordRects(this.editor, range.from, range.to)
        .map(({ left, top, right, bottom }) => ({ left, top, right, bottom })))
      boxes.forEach((box: Box, line: number) => {
        const local = { left: box.left - origin.left, right: box.right - origin.left,
          top: box.top - origin.top, bottom: box.bottom - origin.top }
        const path = document.createElementNS(svg, 'path')
        path.setAttribute('d', shapePath(shape, local, hashSeed(`${range.from}:${range.to}:${line}:${shape}`)))
        path.setAttribute('data-ink-shape', shape)
        path.setAttribute('data-ink-from', String(range.from))
        path.setAttribute('data-ink-to', String(range.to))
        if (shape === 'highlight') {
          path.setAttribute('fill', color)
          path.setAttribute('opacity', '0.36')
          this.under.append(path)
        } else {
          path.setAttribute('fill', 'none')
          path.setAttribute('stroke', color)
          path.setAttribute('stroke-width', '2.8')
          path.setAttribute('stroke-linecap', 'round')
          path.setAttribute('stroke-linejoin', 'round')
          this.over.append(path)
        }
      })
    }
  }

  recognize(raw: number[][]): boolean {
    const points = raw.map(([x, y]) => ({ x, y }))
    const stroke = boundsOf(points)
    const paper = this.surface.parentElement ?? this.surface
    const origin = paper.getBoundingClientRect()
    const words: WordBox[] = []
    let index = 0
    this.editor.state.doc.descendants((node, position) => {
      if (!node.isTextblock) return true
      const block = this.editor.view.nodeDOM(position)
      if (block instanceof Element) {
        const box = block.getBoundingClientRect()
        if (box.right - origin.left < stroke.left - 40 ||
            box.left - origin.left > stroke.right + 40 ||
            box.bottom - origin.top < stroke.top - 40 ||
            box.top - origin.top > stroke.bottom + 40) return false
      }
      for (const word of inkWords(node, position + 1)) {
        for (const box of wordRects(this.editor, word.from, word.to)) {
          if (box.width < 1 || box.height < 1) continue
          words.push({ index, from: word.from, to: word.to,
            left: box.left - origin.left, right: box.right - origin.left,
            top: box.top - origin.top, bottom: box.bottom - origin.top })
        }
        index++
      }
      return false
    })
    const result = recogniseStroke(points, words)
    return result.kind === 'mark' && this.editor.commands.setInkMark({
      shape: result.shape, color: DEFAULT_INK_COLOR, from: result.from, to: result.to })
  }

  highlight(raw: number[][]): boolean {
    const points = raw.map(([x, y]) => ({ x, y }))
    const dense = densify(points, 2), stroke = boundsOf(points)
    const paper = this.surface.parentElement ?? this.surface
    const origin = paper.getBoundingClientRect()
    const covered: { pos: number; char: string }[] = []
    this.editor.state.doc.descendants((node, position) => {
      if (!node.isTextblock) return true
      const block = this.editor.view.nodeDOM(position)
      if (!(block instanceof Element)) return false
      const box = block.getBoundingClientRect()
      if (box.right - origin.left < stroke.left - 30 ||
          box.left - origin.left > stroke.right + 30 ||
          box.bottom - origin.top < stroke.top - 30 ||
          box.top - origin.top > stroke.bottom + 30) return false
      for (const word of inkWords(node, position + 1)) {
        for (const { index, segment } of graphemes.segment(word.text)) {
          const rect = wordRects(this.editor, word.from + index,
            word.from + index + segment.length).find((value) => value.width > 0)
          if (!rect) continue
          const centre = { x: (rect.left + rect.right) / 2 - origin.left,
            y: (rect.top + rect.bottom) / 2 - origin.top }
          if (bandCovers(dense, centre, Math.max(9, rect.height * 0.42))) {
            covered.push({ pos: word.from, char: word.text })
            break
          }
        }
      }
      return false
    })
    const filled = [...covered]
    for (let index = 1; index < covered.length; index++) {
      const previous = covered[index - 1]!, next = covered[index]!
      const start = previous.pos + previous.char.length
      if (next.pos <= start || next.pos - start > 2) continue
      const between = this.editor.state.doc.textBetween(start, next.pos, '\n', '\ufffc')
      if (/^[ \t]+$/.test(between))
        for (let pos = start; pos < next.pos; pos++) filled.push({ pos, char: ' ' })
    }
    const ranges = coveredRanges(filled)
    if (!ranges.length) return false
    const chain = this.editor.chain()
    for (const range of ranges) chain.setInkMark({ shape: 'highlight', color: '#f5c400', ...range })
    return chain.run()
  }

  erase(raw: number[][]): boolean {
    const points = densify(raw.map(([x, y]) => ({ x, y })), 3)
    const paper = this.surface.parentElement ?? this.surface
    const origin = paper.getBoundingClientRect()
    const transaction = closeHistory(this.editor.state.tr)
    for (const range of inkRanges(this.editor)) {
      const touched = wordRects(this.editor, range.from, range.to).some((rect) =>
        points.some((point) => point.x >= rect.left - origin.left - 10 &&
          point.x <= rect.right - origin.left + 10 &&
          point.y >= rect.top - origin.top - 10 &&
          point.y <= rect.bottom - origin.top + 10))
      if (touched) transaction.removeMark(range.from, range.to, range.mark)
    }
    if (!transaction.docChanged) return false
    this.editor.view.dispatch(transaction)
    return true
  }

  dispose() {
    this.disposed = true
    if (this.frame) cancelAnimationFrame(this.frame)
    this.editor.off('transaction', this.onTransaction)
    this.observer.disconnect()
    this.under.remove()
    this.over.remove()
  }
}
