import { all, one } from '../store'
import { clean, policy, type CheckedRead, type ReadInput } from './contract'

const start = /^(?:count (?:the )?words|how many words|(?:what(?:'s| is) (?:the )?)?word count)\b/i
type Head = { id: string; title: string; head: number }
function target(input: ReadInput): Head | undefined {
  const docs: Head[] = all('SELECT id,title,head FROM documents WHERE space=?', input.scope)
  const query = clean(input.clause)
    .replace(start, '')
    .trim()
    .replace(/^(?:are there |are |does )?(?:in |for |of )?/i, '')
    .replace(/ have$/i, '')
  const key = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()
  const wanted = key(query)
  const names = [input.alias, input.name].flatMap((n) => [n, '@' + n])
  const candidates = docs.filter((d) => {
    const titles = [d.title, 'the document ' + d.title, 'document ' + d.title]
    const forms = [
      ...titles,
      ...names.flatMap((n) =>
        titles.flatMap((t) => [t + ' in ' + n, n + ': ' + t, n + ' / ' + t, n + ' ' + t]),
      ),
    ]
    if (docs.length === 1)
      forms.push('', ...names, 'the document', 'this document', ...names.map((n) => 'the document in ' + n))
    return forms.some((s) => key(s) === wanted)
  })
  if (candidates.length === 1) return candidates[0]
}

// Count letter/number runs in the stored source. Marks continue a run,
// apostrophes join internal letters and hyphens separate words.
export function countWords(text: string) {
  let n = 0
  const words = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/gu
  while (words.test(text)) n++
  return n
}
function check(text: string) {
  let inside = false,
    apostrophe = false,
    n = 0
  for (const char of text) {
    if (/[\p{L}\p{N}]/u.test(char)) {
      if (!inside) n++
      inside = true
      apostrophe = false
    } else if (inside && !apostrophe && (char === "'" || char === '’')) {
      apostrophe = true
    } else if (apostrophe || !/\p{M}/u.test(char)) {
      inside = false
      apostrophe = false
    }
  }
  return n
}
export const words: CheckedRead = {
  ...policy,
  id: 'document.words',
  version: 1,
  matches: (clause) => start.test(clause),
  execute(input) {
    const d = target(input)
    if (!d) return null
    const row = one('SELECT body FROM revisions WHERE doc=? AND version=?', d.id, d.head)
    return row?.body != null ? { document: d.id, revision: d.head, value: countWords(row.body) } : null
  },
  verify(input, { document, revision, value }) {
    const d = target(input)
    if (!d || d.id !== document || d.head !== revision) return null
    const row = one(
      `SELECT r.body FROM documents d JOIN revisions r ON r.doc=d.id AND d.head=r.version
   WHERE d.space=? AND d.id=? AND r.version=?`,
      input.scope,
      document,
      revision,
    )
    if (row?.body == null || check(row.body) !== value) return null
    return (
      input.name +
      ' · ' +
      d.title +
      ' · revision ' +
      revision +
      ' · ' +
      value +
      (value === 1 ? ' word' : ' words')
    )
  },
}
