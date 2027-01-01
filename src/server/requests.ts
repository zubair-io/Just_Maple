import { recognizes } from './reads'
// Keep exact UTF-8 offsets in the original message. Exclude quoted regions
// before matching Space names, including commands inside pasted Markdown.
type Kind = 'quoted' | 'guarded' | 'review' | 'transfer' | 'count' | 'question' | 'remember' | 'separator'
const deny =
  /\b(?:if|unless|never|not|without|until|except|avoid|don['’]t|shouldn['’]t|cannot|no|stop|cancel|instead)\b/i
const preface = /^(?:(?:and|then|also|please|could you|can you|would you|will you|just)\s+)*/i
function classify(text: string): Kind {
  const clause = text.trim().replace(preface, '')
  if (!/[\p{L}\p{N}]/u.test(clause)) return 'separator'
  if (
    deny.test(clause) &&
    (recognizes(clause) ||
      /\b(review|audit|share|save|add|transfer|put|send|copy|count|how many|remember|find gaps)\b/i.test(
        clause,
      ))
  )
    return 'guarded'
  if (/^(review|audit|find gaps|find missing tests)\b/i.test(clause)) return 'review'
  if (/^(put|save|share|copy|transfer|send|add)\b/i.test(clause)) return 'transfer'
  if (recognizes(clause)) return 'count'
  if (/^remember\s+/i.test(clause)) return 'remember'
  return 'question'
}
const opening = /(?:^[ \t]*>[^\n]*$)|```|~~~|[`"“‘«]|(?<![\p{L}\p{N}])'/gmu
const close: Record<string, string> = { '“': '”', '‘': '’', '«': '»' }
export function parseRequest(text: string) {
  const parts: { kind: Kind; start: number; end: number; text: string }[] = []
  let cursor = 0,
    offset = 0
  function take(end: number, quoted = false) {
    if (end <= cursor) return
    const value = text.slice(cursor, end)
    const next = offset + Buffer.byteLength(value)
    parts.push({ kind: quoted ? 'quoted' : classify(value), start: offset, end: next, text: value })
    cursor = end
    offset = next
  }
  function read(end: number) {
    const raw = text.slice(cursor, end),
      base = cursor
    for (const sep of raw.matchAll(
      /[.!?;\n]+\s*|(?:,\s*|(?<!\s)\s+)(?=(?:(?:and|then|also|but)\s+){1,3}(?:please\s+)?(?:review|audit|copy|share|transfer|put|send|save|add|count|what|who|why|where|when|how|do not|don['’]t|remember)\b)/gi,
    )) {
      take(base + sep.index + sep[0].length)
    }
    take(end)
  }
  const scanner = new RegExp(opening)
  for (let m = scanner.exec(text); m; m = scanner.exec(text)) {
    read(m.index)
    const start = m[0]
    if (start.trimStart().startsWith('>')) take(scanner.lastIndex, true)
    else {
      const finish = close[start] || start
      let end = text.indexOf(finish, scanner.lastIndex)
      while (
        end >= 0 &&
        (text[end - 1] === '\\' || ((finish === "'" || finish === '’') && /\p{L}/u.test(text[end + 1] || '')))
      )
        end = text.indexOf(finish, end + 1)
      take(end < 0 ? text.length : end + finish.length, true)
      scanner.lastIndex = cursor
    }
  }
  read(text.length)
  const get = (kind: Kind) =>
    parts
      .filter((p) => p.kind === kind)
      .map((p) => p.text.trim())
      .join(' ')
  const guarded = get('guarded')
  const remember = get('remember')
  const active = parts.filter((p) => !['quoted', 'guarded', 'separator'].includes(p.kind))
  const visible = active
    .map((p) => p.text)
    .join(' ')
    .trim()
  const review = get('review'),
    count = get('count'),
    question = get('question'),
    transfer = get('transfer')
  return {
    visible,
    review,
    count,
    transfer,
    question,
    remember,
    quoted: get('quoted'),
    guarded,
    ambiguous:
      active.length > 32 ||
      (!!guarded && !!transfer) ||
      (deny.test(question) && !!(review || transfer || count || remember)) ||
      (parts.some((p) => p.kind === 'guarded') &&
        parts.find((p) => p.kind !== 'quoted' && p.kind !== 'separator')?.kind === 'guarded' &&
        !!(review || transfer || remember)) ||
      /^(?:no|cancel|stop)\b/i.test(question) ||
      active.filter((p) => p.kind === 'transfer').length > 1,
    clauses: parts.map(({ kind, start, end }) => ({ kind, start, end })),
  }
}
