// Times the pen's hot path under Bun, against the TypeScript that draws until the library is there:
//   bun ../ink/wasm/test/bench.ts      (from src/web)
// A first number only: the per-frame figure that counts is the browser's.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from '../../../web/projects/maple-server/src/lib/notes/editor/extensions/ink/ink-stroke';
import * as wasm from '../pkg/jm_ink_wasm.js';

wasm.initSync({ module: readFileSync(join(import.meta.dir, '../pkg/jm_ink_wasm_bg.wasm')) });

const points: number[][] = [];
for (let i = 0; i < 400; i++) points.push([100 + i * 1.7, 300 + Math.sin(i / 9) * 40, 0.3 + 0.5 * Math.abs(Math.sin(i / 23))]);
const flat = new Float64Array(points.flat());

function time(name: string, run: () => unknown): number {
  for (let i = 0; i < 200; i++) run();
  const n = 2000;
  const t = performance.now();
  for (let i = 0; i < n; i++) run();
  const per = ((performance.now() - t) / n) * 1000;
  console.log(`${name.padEnd(34)} ${per.toFixed(1).padStart(8)} µs`);
  return per;
}

console.log('400-point pen stroke, per call:');
time('pressureDiscs  TypeScript', () => ts.pressureDiscs(points, 2.5));
time('pressureDiscs  wasm', () => wasm.pressureDiscs(flat, 2.5));
time('thinStroke     wasm', () => wasm.thinStroke(flat, 0.25));
time('steadyPressure TypeScript', () => ts.steadyPressure(points));
time('steadyPressure wasm', () => wasm.steadyPressure(flat));
