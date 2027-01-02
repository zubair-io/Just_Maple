// The wasm build of the ink library against the web's TypeScript, under Bun: the
// rules the web still has are asked here, the ones it no longer has answered into
// tests/web-parity.json before they were removed (#152).
//
//   cd src/ink/wasm && ./build.sh
//   cd ../../web && bun install          # once
//   bun test ../ink/wasm/test
//
// INK_PAGES=<folder>[:<folder>...] also reads every page with ink in those folders
// (read only) and checks its block is found, and written back, as the web does.

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from '../../../web/projects/maple-server/src/lib/notes/editor/extensions/ink/ink-stroke';
import * as merge from '../../../web/projects/maple-server/src/lib/notes/markdown/ink-merge';
import * as wasm from '../pkg/jm_ink_wasm.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const recorded = JSON.parse(readFileSync(join(import.meta.dir, '../../tests/web-parity.json'), 'utf8')) as Record<string, Any[]>;

wasm.initSync({ module: readFileSync(join(import.meta.dir, '../pkg/jm_ink_wasm_bg.wasm')) });

let seed = 20261223;
function rand(): number {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}
const between = (a: number, b: number) => a + (b - a) * rand();
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

function path(n: number, pressure: boolean, rough: number): number[][] {
  let x = between(-50, 900);
  let y = between(-50, 1500);
  let angle = between(0, Math.PI * 2);
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    angle += between(-rough, rough);
    const step = between(0.2, 6);
    x += Math.cos(angle) * step;
    y += Math.sin(angle) * step;
    const p = [round(x, 1), round(y, 1)];
    if (pressure) p.push(rand() < 0.05 ? 0 : round(between(0, 1), 2));
    out.push(p);
  }
  return out;
}

function stroke(i: number): ts.StrokeLike & Record<string, unknown> {
  const pressure = rand() < 0.5;
  const shape = rand() < 0.2 ? pick(['line', 'arrow', 'rect', 'ellipse'] as const) : null;
  const pts = shape ? path(2, false, 3) : path(Math.floor(between(1, 80)), pressure, pick([0.05, 0.4, 1.5]));
  const s: Record<string, unknown> = { id: `w${i}`, color: '#222222', width: pick([1.5, 2.5, 5, 18]) };
  if (rand() < 0.1) s['tool'] = 'highlighter';
  if (!pressure && rand() < 0.5) s['pressure'] = 'simulated';
  if (shape) {
    s['kind'] = 'shape';
    s['shape'] = shape;
  }
  s['space'] = 'canvas';
  const b = ts.boxAround(pts);
  s['box'] = b;
  s['points'] = pts.map((p) => [round(p[0]! - b.x, 1), round(p[1]! - b.y, 1), ...p.slice(2)]);
  if (rand() < 0.25) s['xf'] = { r: pick([0, 15, 90, -33.5]), sx: pick([1, 1.5, 0.5]), sy: pick([1, 2]) };
  return s as ts.StrokeLike & Record<string, unknown>;
}

/** Points as the binding takes them: x, y, pressure (NaN for none). */
function flat(points: readonly (readonly number[])[]): Float64Array {
  const out = new Float64Array(points.length * 3);
  points.forEach((p, i) => {
    out[i * 3] = p[0]!;
    out[i * 3 + 1] = p[1]!;
    out[i * 3 + 2] = p.length > 2 ? p[2]! : NaN;
  });
  return out;
}

/** The binding's points back as the web's arrays (pressure only when there). */
function unflat(a: Float64Array, stride = 3): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < a.length; i += stride) {
    const p = Array.from(a.subarray(i, i + stride));
    out.push(stride === 3 && Number.isNaN(p[2]) ? p.slice(0, 2) : p);
  }
  return out;
}

/** Equal, allowing the last bits of trig and square roots to differ between engines. */
function close(a: unknown, b: unknown, what: string): void {
  if (typeof a === 'number' && typeof b === 'number') {
    const ok = a === b || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1);
    if (!ok) throw new Error(`${what}: ${a} vs ${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) throw new Error(`${what}: length ${a.length} vs ${b.length}`);
    a.forEach((v, i) => close(v, b[i], `${what}[${i}]`));
    return;
  }
  expect(a).toEqual(b as never);
}

const strokes = Array.from({ length: 300 }, (_, i) => stroke(i));

describe('strokes', () => {
  test('placed points, lines, bounds, outline', () => {
    for (const s of strokes) {
      const json = JSON.stringify(s);
      close(unflat(wasm.placedPoints(json)), ts.placedPoints(s), `placed ${s['id']}`);
      close(wasm.elementLines(json).map((l: Float64Array) => unflat(l)), ts.elementLines(s), `lines ${s['id']}`);
      const b = ts.elementBounds(s);
      const wb = wasm.elementBounds(json);
      close(wb ? Array.from(wb) : null, b ? [b.left, b.top, b.right, b.bottom] : null, `bounds ${s['id']}`);
      const width = Number(s.width);
      const discs = ts.pressureDiscs(ts.placedPoints(s), width);
      close(unflat(wasm.pressureDiscs(flat(ts.placedPoints(s)), width)), discs, `discs ${s['id']}`);
      expect(wasm.drawnWithPressure(json)).toBe(ts.drawnWithPressure(s));
    }
  });

  test('distance and lasso, as recorded', () => {
    for (const [i, c] of recorded['geometry']!.entries()) {
      const json = JSON.stringify(c.stroke);
      close(wasm.distanceToElement(json, c.probe[0], c.probe[1]), c.distance ?? Infinity, `distance ${i}`);
      expect(wasm.lassoTakes(json, new Float64Array(c.lasso.flat()))).toBe(c.lassoTakes);
    }
  });

  test('steadied pressure and boxes', () => {
    for (let i = 0; i < 300; i++) {
      const pts = path(Math.floor(between(2, 300)), rand() < 0.6, pick([0.02, 0.3, 1]));
      if (pts[0]!.length > 2) close(unflat(wasm.steadyPressure(flat(pts))), ts.steadyPressure(pts), `steady ${i}`);
      const tb = ts.boxAround(pts);
      close(Array.from(wasm.boxAround(flat(pts))), [tb.x, tb.y, tb.w, tb.h], `box ${i}`);
    }
  });

  test('thinned and finished strokes, as recorded', () => {
    for (const [i, c] of recorded['thinning']!.entries()) {
      const { points, ...ink } = c.input;
      close(unflat(wasm.thinStroke(flat(points), c.tolerance)), c.thinned, `thin ${i}`);
      const made = JSON.parse(wasm.finishStroke(JSON.stringify(ink), flat(points), c.tolerance)!);
      delete made.id;
      expect(JSON.stringify(made)).toBe(JSON.stringify(c.finished));
    }
  });

  test('shapes and erased ids, as recorded; a drop is where the drag showed it', () => {
    for (const [i, c] of recorded['shapes']!.entries())
      close(Array.from(wasm.constrainShape(c.shape, c.from[0], c.from[1], c.to[0], c.to[1])), c.constrained, `constrain ${i}`);
    for (const c of recorded['tombstones']!) expect(wasm.withTombstones(c.list, c.ids)).toEqual(c.out);
    for (const s of strokes.slice(0, 100)) {
      const dx = round(between(-100, 100), 1);
      const dy = round(between(-100, 100), 1);
      expect(JSON.parse(wasm.movedElement(JSON.stringify(s), dx, dy))).toEqual(
        JSON.parse(JSON.stringify(ts.draggedElement(s, dx, dy))),
      );
    }
  });
});

// ---- fences and merges --------------------------------------------------------

/** The page's block is found where the web finds it, with the same data. Returns it, or null. */
function checkFence(md: string): { start: number; end: number; json: string } | null {
  const t = merge.findInkFence(md);
  const w = wasm.findInkFence(md) as { start: number; end: number; json: string } | undefined;
  if (!t) {
    expect(w ?? null).toBeNull();
    return null;
  }
  expect(w).toBeTruthy();
  expect([w!.start, w!.end]).toEqual([t.start, t.end]);
  // Compared as written: the binding hands the data over as JSON text, so an
  // old page's -0 comes back as 0, which JSON.stringify writes as 0 anyway.
  expect(JSON.parse(w!.json)).toEqual(JSON.parse(JSON.stringify(t.data)));
  return w!;
}

describe('fences and merges', () => {
  test('ink blocks are written, and found in a page, as recorded', () => {
    for (const [i, c] of recorded['fenceData']!.entries()) {
      expect(wasm.writeInkFence(JSON.stringify(c.data))).toBe(c.json);
      const extra = i % 7 === 0 ? '\n\n```js\nnot ink\n```' : '';
      checkFence(`# A page\n\nSome text é ✏️ to move the offsets.${extra}\n\n\`\`\`maple:ink\n${c.json}\n\`\`\`\n`);
    }
  });

  test('pages merge as recorded', () => {
    for (const c of recorded['merges']!) {
      const { ok, markdown, reason } = wasm.mergePageInk(c.base ?? undefined, c.mine, c.theirs) as Any;
      expect(ok ? { ok, markdown } : { ok, reason }).toEqual(c.page);
    }
  });

  test('stroke lists merge the same', () => {
    for (let i = 0; i < 100; i++) {
      const base = strokes.slice(i, i + 10);
      const mine = [...base.slice(1), stroke(5000 + i)];
      const theirs = base.slice(0, 8);
      const input = { base, mine, theirs, mineDeleted: [String(base[0]!['id'])], theirsDeleted: [], onConflict: 'fail' };
      const tr = merge.mergeStrokes({ ...input, onConflict: 'fail' } as never);
      const wr = JSON.parse(wasm.mergeStrokes(JSON.stringify(input)));
      expect(JSON.parse(JSON.stringify(wr))).toEqual(JSON.parse(JSON.stringify({ ok: tr.ok, ...(tr.ok ? { strokes: tr.strokes, deleted: tr.deleted } : { reason: tr.reason }) })));
    }
  });

  const folders = (process.env['INK_PAGES'] ?? '').split(':').filter(Boolean);
  test.skipIf(folders.length === 0)('real pages (read only)', () => {
    let pages = 0;
    let inked = 0;
    let relaid = 0;
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (name === 'node_modules') continue;
        let isDir: boolean;
        try {
          isDir = statSync(path).isDirectory();
        } catch {
          continue; // a link to something gone
        }
        if (isDir) walk(path);
        else if (name.endsWith('.md')) {
          pages++;
          const md = readFileSync(path, 'utf8');
          if (md.includes('maple:ink')) inked++;
          const f = checkFence(md);
          // A page in the editor's layout saves back byte for byte. (One written
          // by an older reMarkable build, `1.0`, is rewritten in it instead.)
          if (!f || wasm.writeInkFence(f.json) === md.slice(f.start, f.end)) {
            if (!wasm.roundTrips(md)) throw new Error(`does not save back unchanged: ${path} (fence: ${!!f})`);
          } else relaid++;
        }
      }
    };
    folders.forEach(walk);
    console.log(`real pages: ${pages} read, ${inked} with ink, all the same; ${relaid} in an older layout`);
  });
});
