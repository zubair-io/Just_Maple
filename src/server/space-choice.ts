import { Problem, all, spaces, requireThat } from './store'

type SpaceRef = { id: string; name: string; epoch: number }
export class SpaceChoice extends Problem {
  constructor(public choice: { slot: 'source' | 'target'; options: SpaceRef[]; source?: SpaceRef }) {
    super('Select the intended Space first', 409)
  }
}
export function refs(
  actor: string,
  text: string,
  slot: 'source' | 'target',
  binding?: any,
  reader?: string,
  source?: any,
) {
  const names = spaces(actor).filter((s) => !s.archived)
  const matches = names
    .flatMap((s) => [
      s,
      ...all('SELECT name FROM aliases WHERE space=?', s.id).map((a) => ({ ...s, name: a.name })),
    ])
    .filter((s) =>
      new RegExp(
        '(?:^|[^\\p{L}\\p{N}])' + s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}])',
        'iu',
      ).test(text),
    )
  const sorted = matches.sort(
    (a, b) =>
      text.toLowerCase().indexOf(a.name.toLowerCase()) - text.toLowerCase().indexOf(b.name.toLowerCase()),
  )
  if (reader && !/\b(put|save|copy|send|share|add|transfer)\b/i.test(text))
    return sorted.filter((m) => m.id === reader).slice(0, 1)

  const candidates = sorted.filter((m, i) => sorted.findIndex((n) => n.id === m.id) === i)
  const describe = (s: any) => ({ id: s.id, name: s.name, epoch: s.epoch })
  const sourceRef = source ? describe(source) : undefined
  if (binding) {
    const matched = candidates.find((m) => m.id === binding.id)
    const current = names.find((s) => s.id === binding.id)
    requireThat(
      matched &&
        current?.name === binding.name &&
        current?.epoch === binding.epoch &&
        (!sourceRef ||
          (sourceRef.id === binding.source?.id &&
            sourceRef.epoch === binding.source?.epoch &&
            sourceRef.name === binding.source?.name)),
      'Space changed. Check the audience before resending.',
      409,
    )
    // One selection resolves only the colliding name, never an unrelated mention.
    return candidates.filter(
      (m) => m.id === matched.id || m.name.toLowerCase() !== matched.name.toLowerCase(),
    )
  }
  for (const m of sorted) {
    const group = sorted.filter((n) => n.name.toLowerCase() === m.name.toLowerCase())
    const options = names.filter((s) => group.some((g) => s.id === g.id)).map(describe)
    if (options.length > 1) throw new SpaceChoice({ slot, options, source: sourceRef })
  }
  return candidates
}
