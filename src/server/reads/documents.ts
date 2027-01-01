import { all, one } from '../store'
import { type CheckedRead, policy, clean } from './contract'

export const documents: CheckedRead = {
  ...policy,
  id: 'documents.count',
  version: 1,
  matches: (clause) => /^(count|how many)\s+(?:the\s+)?(?:documents?|docs?)\b/i.test(clause),
  execute({ scope, clause, alias }) {
    const rest = clean(clause)
      .toLowerCase()
      .replace(alias.toLowerCase(), '')
      .replace(/\b(and|then|also|count|the|how|many|documents?|docs|are|in|does|have)\b|[?@.,!;\s]/g, '')
    if (rest) return null
    return { value: one('SELECT COUNT(*) n FROM documents WHERE space=?', scope).n }
  },
  verify({ scope, name }, { value }) {
    const rows = all('SELECT id FROM documents WHERE space=?', scope)
    if (rows.length !== value) return null
    return name + ' has ' + value + ' document' + (value === 1 ? '' : 's') + '.'
  },
}
