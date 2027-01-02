import { expect, test } from 'bun:test'
import { bandCovers, coveredRanges, densify } from '../../src/web/notebook-text-ink/highlight'

test('a fast highlighter stroke still covers letters between pointer events', () => {
  const path = densify([{ x: 0, y: 20 }, { x: 120, y: 20 }], 2)
  expect(path.length).toBeGreaterThan(50)
  expect(bandCovers(path, { x: 60, y: 20 }, 9)).toBe(true)
  expect(bandCovers(path, { x: 125, y: 20 }, 9)).toBe(false)
  expect(bandCovers(path, { x: 60, y: 50 }, 9)).toBe(false)
  const turn = densify([{ x: 0, y: 20 }, { x: 0, y: 60 },
    { x: 120, y: 60 }, { x: 120, y: 20 }], 2)
  expect(bandCovers(turn, { x: 60, y: 20 }, 9)).toBe(false)
})

test('adjacent highlighted words keep their space but never end on one', () => {
  expect(coveredRanges([
    { pos: 6, char: 'Maple' }, { pos: 5, char: ' ' }, { pos: 0, char: 'Hello' },
    { pos: 11, char: ' ' },
  ])).toEqual([{ from: 0, to: 11 }])
})
