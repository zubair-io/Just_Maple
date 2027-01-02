import { boundsOf, type Box, type InkShape, type Point } from './ink-geometry';

/**
 * Classifies a finished pen stroke as one of the four word marks, fitted to
 * the word(s) it was drawn on, or keeps it as a freehand drawing.
 *
 * The rule of thumb is "never guess": a stroke becomes a mark only when its
 * shape is clear and the words it covers are unambiguous. Everything else
 * stays the stroke the writer drew.
 *
 * Shape (all measured on the stroke's own points, in CSS pixels):
 *
 * - **circle**: the pen turned through at least ~0.8 of a full turn and came
 *   back near where it started (gap under 35 % of the loop's size), and the
 *   loop is at least half a line tall. It marks the words whose centres are
 *   inside the loop. A word the loop cuts through (centre outside, but at
 *   least 25 % of its width inside the loop's box) makes it ambiguous.
 * - **highlight**: a back-and-forth scribble (the horizontal direction
 *   reverses at least twice by more than 4 px) that covers at least 30 % of
 *   the word's height.
 * - **strike / underline**: an open, flat stroke (under 0.6 of a line tall
 *   and under 0.45 as tall as it is wide). Its median height, as a fraction
 *   of the word box from the top, decides: 0.30–0.72 strike (through the
 *   x-height), 0.72–1.5 underline (baseline and below). Higher than 0.30 is
 *   above the word: freehand.
 *
 * Fit: a word is covered by a strike, underline or highlight when the
 * stroke spans at least half its width. The covered words must be
 * consecutive and on one line, and the stroke may not run past them by more
 * than max(24 px, 60 % of their width); otherwise it is freehand.
 */

/** A word on screen: its document range and one box per line it occupies. */
export interface WordBox extends Box {
  /** Reading order of the word in the document. */
  index: number;
  from: number;
  to: number;
}

export type InkRecognition =
  | { kind: 'mark'; shape: InkShape; from: number; to: number; words: number[] }
  | { kind: 'freehand'; reason: string }
  | { kind: 'ignore' };

export interface StrokeFeatures {
  bounds: Box;
  width: number;
  height: number;
  length: number;
  /** Gap between first and last point over the larger side of the bounds. */
  closure: number;
  /** Signed turning, in full turns. */
  turns: number;
  /** Horizontal direction changes larger than 4 px. */
  reversals: number;
  medianY: number;
}

export function strokeFeatures(points: readonly Point[]): StrokeFeatures {
  const bounds = boundsOf(points);
  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  }
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const closure = Math.hypot(last.x - first.x, last.y - first.y) / Math.max(width, height, 1);

  // Turning, on the stroke resampled every 3 px so jitter does not count.
  const sampled: Point[] = [first];
  for (const p of points) {
    const q = sampled[sampled.length - 1]!;
    if (Math.hypot(p.x - q.x, p.y - q.y) >= 3) sampled.push(p);
  }
  let angle = 0;
  for (let i = 2; i < sampled.length; i++) {
    const a = Math.atan2(
      sampled[i - 1]!.y - sampled[i - 2]!.y,
      sampled[i - 1]!.x - sampled[i - 2]!.x,
    );
    const b = Math.atan2(sampled[i]!.y - sampled[i - 1]!.y, sampled[i]!.x - sampled[i - 1]!.x);
    let d = b - a;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    angle += d;
  }

  // Horizontal reversals with a 4 px dead band.
  let reversals = 0;
  let dir = 0;
  let pivot = first.x;
  for (const p of points) {
    const dx = p.x - pivot;
    if (dir >= 0 && dx < -4) {
      if (dir > 0) reversals++;
      dir = -1;
      pivot = p.x;
    } else if (dir <= 0 && dx > 4) {
      if (dir < 0) reversals++;
      dir = 1;
      pivot = p.x;
    } else if ((dir > 0 && p.x > pivot) || (dir < 0 && p.x < pivot)) {
      pivot = p.x;
    }
  }

  const ys = points.map((p) => p.y).sort((a, b) => a - b);
  return {
    bounds,
    width,
    height,
    length,
    closure,
    turns: angle / (2 * Math.PI),
    reversals,
    medianY: ys[Math.floor(ys.length / 2)]!,
  };
}

function insidePolygon(p: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

const heightOf = (b: Box) => b.bottom - b.top;
const widthOf = (b: Box) => b.right - b.left;

function horizontalCoverage(word: Box, from: number, to: number): number {
  const overlap = Math.min(word.right, to) - Math.max(word.left, from);
  return Math.max(0, overlap) / Math.max(1, widthOf(word));
}

function sameLine(a: Box, b: Box): boolean {
  const mid = (a.top + a.bottom) / 2;
  return mid > b.top && mid < b.bottom;
}

/** The covered words as one mark, if they are consecutive and on one line. */
function fit(shape: InkShape, words: WordBox[], stroke: Box): InkRecognition {
  if (words.length === 0) return { kind: 'freehand', reason: 'no word under the stroke' };
  const sorted = [...words].sort((a, b) => a.index - b.index || a.left - b.left);
  const indexes = [...new Set(sorted.map((w) => w.index))];
  for (let i = 1; i < indexes.length; i++) {
    if (indexes[i] !== indexes[i - 1]! + 1)
      return { kind: 'freehand', reason: 'words not consecutive' };
  }
  if (!sorted.every((w) => sameLine(w, sorted[0]!))) {
    return { kind: 'freehand', reason: 'words on more than one line' };
  }
  if (shape !== 'circle') {
    const left = Math.min(...sorted.map((w) => w.left));
    const right = Math.max(...sorted.map((w) => w.right));
    const slack = Math.max(24, (right - left) * 0.6);
    if (stroke.left < left - slack || stroke.right > right + slack) {
      return { kind: 'freehand', reason: 'stroke runs well past the words' };
    }
  }
  return {
    kind: 'mark',
    shape,
    from: Math.min(...sorted.map((w) => w.from)),
    to: Math.max(...sorted.map((w) => w.to)),
    words: indexes,
  };
}

export function recogniseStroke(
  points: readonly Point[],
  words: readonly WordBox[],
): InkRecognition {
  if (points.length < 2) return { kind: 'ignore' };
  const f = strokeFeatures(points);
  if (f.length < 6) return { kind: 'ignore' };

  const near = words.filter(
    (w) =>
      w.right > f.bounds.left - 40 &&
      w.left < f.bounds.right + 40 &&
      w.bottom > f.bounds.top - 40 &&
      w.top < f.bounds.bottom + 40,
  );
  if (near.length === 0) return { kind: 'freehand', reason: 'no text near the stroke' };
  const heights = near.map(heightOf).sort((a, b) => a - b);
  const lineHeight = heights[Math.floor(heights.length / 2)]!;

  // Circle: a closed loop.
  const loopy = Math.abs(f.turns) >= 0.8 && f.closure < 0.35;
  if (loopy && f.height >= lineHeight * 0.5 && f.width >= 8) {
    const inside: WordBox[] = [];
    const partial: WordBox[] = [];
    const neighbours: { word: WordBox; overlap: number }[] = [];
    const middle = (f.bounds.left + f.bounds.right) / 2;
    for (const w of near) {
      const centre = { x: (w.left + w.right) / 2, y: (w.top + w.bottom) / 2 };
      if (insidePolygon(centre, points)) {
        inside.push(w);
      } else if (sameLine(w, f.bounds)) {
        const left = Math.max(w.left, f.bounds.left);
        const right = Math.min(w.right, f.bounds.right);
        if (right > left) {
          neighbours.push({ word: w, overlap: right - left });
          if (insidePolygon({ x: (left + right) / 2, y: centre.y }, points)) {
            partial.push(w);
          }
        }
      }
    }
    // A loop that encloses a word may graze the edge of the word beside it across
    // a narrow Lato space (< 8 px) without making the circled word ambiguous.
    const clipped = neighbours
      .filter(
        ({ word, overlap }) =>
          overlap >= (inside.length ? Math.max(8, widthOf(word) * 0.3) : widthOf(word) * 0.25),
      )
      .map(({ word }) => word);
    // A loop around just a letter can still unambiguously name its word.
    const only = partial.length === 1 ? partial[0] : undefined;
    if (
      !inside.length &&
      only &&
      middle >= only.left &&
      middle <= only.right &&
      clipped.every((w) => w === only)
    )
      return fit('circle', [only], f.bounds);
    if (clipped.length)
      return { kind: 'freehand', reason: 'loop cuts through a neighbouring word' };
    return fit('circle', inside, f.bounds);
  }

  // Highlight: a back-and-forth scribble over the words.
  if (f.reversals >= 2 && f.width >= 10) {
    const covered = near.filter((w) => {
      const vertical =
        Math.max(0, Math.min(w.bottom, f.bounds.bottom) - Math.max(w.top, f.bounds.top)) /
        heightOf(w);
      return vertical >= 0.3 && horizontalCoverage(w, f.bounds.left, f.bounds.right) >= 0.5;
    });
    return fit('highlight', covered, f.bounds);
  }

  // Strike or underline: an open, flat stroke.
  if (
    f.closure >= 0.35 &&
    f.height <= lineHeight * 0.6 &&
    f.height <= f.width * 0.45 &&
    f.width >= 10
  ) {
    // The line of words the stroke's median height falls on (or just under).
    const candidates = near
      .map((w) => ({ w, r: (f.medianY - w.top) / heightOf(w) }))
      .filter(
        ({ w, r }) =>
          r >= 0 && r <= 1.5 && horizontalCoverage(w, f.bounds.left, f.bounds.right) >= 0.5,
      );
    if (candidates.length === 0) {
      const above = near.some(
        (w) => f.medianY < w.top && horizontalCoverage(w, f.bounds.left, f.bounds.right) >= 0.5,
      );
      return {
        kind: 'freehand',
        reason: above ? 'stroke above the words' : 'no word under the stroke',
      };
    }
    // Several lines may qualify (an underline is near the next line's top): take the closest fit.
    candidates.sort((a, b) => Math.abs(a.r - 0.75) - Math.abs(b.r - 0.75));
    const line = candidates[0]!.w;
    const onLine = candidates.filter(({ w }) => sameLine(w, line));
    const r = onLine.reduce((sum, c) => sum + c.r, 0) / onLine.length;
    if (r < 0.3) return { kind: 'freehand', reason: 'stroke above the words' };
    return fit(
      r < 0.72 ? 'strike' : 'underline',
      onLine.map(({ w }) => w),
      f.bounds,
    );
  }

  return { kind: 'freehand', reason: 'not a recognised mark shape' };
}
