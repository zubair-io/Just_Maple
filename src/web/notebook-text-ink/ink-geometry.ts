/**
 * Pure geometry for ink marks: grouping a range's client rects into visual
 * lines, and the hand-drawn SVG paths drawn around each line's box.
 *
 * Every wobble comes from a seeded generator, so the same mark on the same
 * layout draws the same path on every redraw (no jitter while typing).
 */

export type InkShape = 'circle' | 'strike' | 'underline' | 'highlight';

export const INK_SHAPES: readonly InkShape[] = ['circle', 'strike', 'underline', 'highlight'];

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * The runs of non-space characters in `text`, as `[from, to)` offsets plus
 * `start`. A mark is drawn around these runs only, so the space before its
 * first word, after its last word, or left at the end of a wrapped line is
 * never inside the circle or under the line.
 */
export function wordRuns(text: string, start = 0): { from: number; to: number }[] {
  return [...text.matchAll(/\S+/g)].map((m) => ({
    from: start + m.index!,
    to: start + m.index! + m[0].length,
  }));
}

/** `from`–`to` without the spaces at either end, or null when it is all space. */
export function trimRange(
  text: string,
  from: number,
  to: number,
): { from: number; to: number } | null {
  const runs = wordRuns(text, from);
  if (runs.length === 0) return null;
  return { from: runs[0]!.from, to: Math.min(to, runs[runs.length - 1]!.to) };
}

/** A small deterministic generator (mulberry32): the same seed gives the same sequence. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit hash of a string (FNV-1a), for seeding. */
export function hashSeed(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Union the rects that share a visual line, top to bottom. A range's
 * `getClientRects()` returns one rect per text fragment (and sometimes the
 * enclosing element's too); two rects are on one line when their vertical
 * centres fall inside each other's span. Empty rects are dropped.
 */
export function lineBoxes(rects: Iterable<Box>): Box[] {
  const lines: Box[] = [];
  const sorted = [...rects]
    .filter((r) => r.right - r.left >= 1 && r.bottom - r.top >= 1)
    .sort((a, b) => a.top - b.top || a.left - b.left);
  for (const r of sorted) {
    const mid = (r.top + r.bottom) / 2;
    const line = lines.find((l) => mid > l.top && mid < l.bottom);
    if (line) {
      line.left = Math.min(line.left, r.left);
      line.right = Math.max(line.right, r.right);
      line.top = Math.min(line.top, r.top);
      line.bottom = Math.max(line.bottom, r.bottom);
    } else {
      lines.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }
  }
  return lines;
}

const round = (n: number) => Math.round(n * 10) / 10;

/** A smooth path through `points` (quadratic curves through the midpoints). */
export function smoothPath(points: Point[], closed = false): string {
  if (points.length === 0) return '';
  if (points.length < 3) {
    return `M${points.map((p) => `${round(p.x)} ${round(p.y)}`).join(' L')}`;
  }
  const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const first = closed ? mid(points[points.length - 1]!, points[0]!) : points[0]!;
  let d = `M${round(first.x)} ${round(first.y)}`;
  const last = closed ? points.length : points.length - 1;
  for (let i = closed ? 0 : 1; i < last; i++) {
    const p = points[i]!;
    const m = mid(p, points[(i + 1) % points.length]!);
    d += ` Q${round(p.x)} ${round(p.y)} ${round(m.x)} ${round(m.y)}`;
  }
  if (!closed) {
    const end = points[points.length - 1]!;
    d += ` L${round(end.x)} ${round(end.y)}`;
  }
  return d;
}

/** An open pen loop. Its flatter lower sweep and turning upper shoulder meet
 * twice at the seam. Work in the line box so a long phrase stays level. */
export function circlePath(
  box: Box,
  seed: number,
  entry?: { left: boolean; bottom: boolean },
): string {
  const rand = seededRandom(seed);
  const h = box.bottom - box.top;
  const padX = Math.max(4, h * 0.2);
  const padY = Math.max(3, h * 0.22);
  const width = box.right - box.left + 2 * padX;
  const height = h + 2 * padY;
  // Let the middle of a long line stretch while the two rounded ends
  // keep the clearance of a short word. This keeps ink off the end glyphs.
  const cap = Math.min(width * 0.4, height * 0.55);
  const pair = (x: number, y: number) =>
    round(box.left - padX + (entry?.left ? width - x : x)) +
    ' ' +
    round(box.top - padY + (entry?.bottom ? 1 - y : y) * height);
  const shoulder = 0.13 + rand() * 0.09;
  const low = 0.88 + rand() * 0.07;
  const end = 0.95 + rand() * 0.35;
  return [
    'M' + pair(width - 0.16 * cap, shoulder + 0.13),
    'C' +
      pair(width - 0.7 * cap, -0.04) +
      ' ' +
      pair(cap * 1.35, -0.02) +
      ' ' +
      pair(cap * 0.38, 0.15),
    'C' + pair(-0.23 * cap, 0.31) + ' ' + pair(-0.13 * cap, low) + ' ' + pair(cap * 0.84, 0.95),
    'C' +
      pair(cap + (width - 2 * cap) * 0.45, 1.03) +
      ' ' +
      pair(width - 0.06 * cap, low + 0.05) +
      ' ' +
      pair(width, 0.62),
    'C' +
      pair(width + 0.1 * cap, 0.36) +
      ' ' +
      pair(width - 0.52 * cap, shoulder - 0.09) +
      ' ' +
      pair(width - end * cap, shoulder + 0.02),
  ].join(' ');
}

/** A slightly wavy horizontal stroke from `x0` to `x1` around height `y`. */
export function wavyLinePath(
  x0: number,
  x1: number,
  y: number,
  seed: number,
  amplitude = 1.2,
): string {
  const rand = seededRandom(seed);
  const step = 7;
  const count = Math.max(2, Math.ceil((x1 - x0) / step));
  const drift = (rand() - 0.5) * amplitude * 1.5;
  const points: Point[] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    points.push({
      x: x0 + (x1 - x0) * t,
      y: y + drift * (t - 0.5) * 2 + (rand() - 0.5) * amplitude,
    });
  }
  return smoothPath(points);
}

/** Where a strike crosses a line box: a little below the middle, through the x-height. */
export function strikeY(box: Box): number {
  return box.top + (box.bottom - box.top) * 0.56;
}

/** Where an underline sits: just under the baseline. */
export function underlineY(box: Box): number {
  return box.bottom - (box.bottom - box.top) * 0.08 + 1;
}

/** A marker band behind `box`: a rounded quadrilateral whose edges wander slightly. */
export function highlightPath(box: Box, seed: number): string {
  const rand = seededRandom(seed);
  const h = box.bottom - box.top;
  const top = box.top + h * 0.1;
  const bottom = box.bottom - h * 0.04;
  // The band's rounded ends stay on the marked characters: a highlight on
  // part of a word never tints the letters beside it, nor the spaces.
  const left = box.left + 1;
  const right = box.right - 1;
  const j = () => (rand() - 0.5) * h * 0.12;
  const points: Point[] = [
    { x: left + 2, y: top + j() },
    { x: (left + right) / 2, y: top + j() },
    { x: right - 2, y: top + j() },
    { x: right + 1, y: (top + bottom) / 2 + j() },
    { x: right - 2, y: bottom + j() },
    { x: (left + right) / 2, y: bottom + j() },
    { x: left + 2, y: bottom + j() },
    { x: left - 1, y: (top + bottom) / 2 + j() },
  ];
  return `${smoothPath(points, true)} Z`;
}

/** The SVG path for one line segment of a mark. */
export function shapePath(shape: InkShape, box: Box, seed: number): string {
  switch (shape) {
    case 'circle':
      return circlePath(box, seed);
    case 'strike':
      return wavyLinePath(box.left - 1, box.right + 1, strikeY(box), seed);
    case 'underline':
      return wavyLinePath(box.left, box.right + 1, underlineY(box), seed);
    case 'highlight':
      return highlightPath(box, seed);
  }
}

/** Bounding box of a list of points. */
export function boundsOf(points: readonly Point[]): Box {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  return { left, top, right, bottom };
}
