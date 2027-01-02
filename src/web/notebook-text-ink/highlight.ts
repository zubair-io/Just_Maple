type Point = { x: number; y: number }

// Japanese Maple's highlighter samples the complete path so fast pointer
// movement cannot skip a letter between browser pointer events.
export function densify(points: readonly Point[], step: number): Point[] {
  const out: Point[] = points.length ? [points[0]!] : []
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1]!, b = points[index]!
    const count = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step)
    for (let sample = 1; sample <= count; sample++) out.push({
      x: a.x + (b.x - a.x) * sample / count,
      y: a.y + (b.y - a.y) * sample / count,
    })
  }
  return out
}

export function bandCovers(path: readonly Point[], centre: Point, tolerance: number) {
  return path.some((point) => Math.abs(point.x - centre.x) <= 2 &&
    Math.abs(point.y - centre.y) <= tolerance)
}

export function coveredRanges(covered: readonly { pos: number; char: string }[]) {
  const sorted = [...covered].sort((a, b) => a.pos - b.pos)
  const ranges: { from: number; to: number; chars: string }[] = []
  for (const value of sorted) {
    const last = ranges.at(-1)
    if (last && value.pos === last.to) {
      last.to = value.pos + value.char.length
      last.chars += value.char
    } else ranges.push({ from: value.pos, to: value.pos + value.char.length, chars: value.char })
  }
  return ranges.map((range) => {
    const leading = range.chars.length - range.chars.trimStart().length
    const trailing = range.chars.length - range.chars.trimEnd().length
    return { from: range.from + leading, to: range.to - trailing }
  }).filter((range) => range.to > range.from)
}
