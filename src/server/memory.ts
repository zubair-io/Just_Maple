import { changeResult } from './changes'
import { Database } from 'bun:sqlite'
import { access, all, one, run, requireThat, word } from './store'

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
const filler = new Set(['what', 'is', 'in', 'the', 'did', 'we', 'when', 'how', 'was', 'our', 'a', 'to', 'of'])

// Expand a complete Space name as one phrase. Partial names and unrelated
// query terms keep their original meaning. Only this membership's labels apply.
function phrases(space: any, text: string, automatic: boolean) {
  const tokens = words(text)
  const names = all('SELECT name FROM aliases WHERE space=?', space.id)
  const labels = names.length
    ? [...new Set([space, ...names].map((s) => words(s.name).join(' ')).filter(Boolean))].sort(
        (a, b) => b.length - a.length,
      )
    : []
  const groups: string[][] = []
  const used = new Set<string>()
  for (let i = 0; i < tokens.length && groups.length < 16;) {
    const label = labels.find((name) => tokens.slice(i, i + name.split(' ').length).join(' ') === name)
    const token = tokens[i]
    i += label ? label.split(' ').length : 1
    if (!label && automatic && filler.has(token)) continue
    const key = label ? '@' : token
    if (used.has(key)) continue
    used.add(key)
    groups.push(label ? labels : [token])
  }
  return { groups, aliases: used.has('@') ? names.map((n) => n.name as string) : [] }
}

// Regenerate from eligible rows so corrections cannot survive in a stale index.
export function search(actor: string, scope: string, text: string, before?: string) {
  const s = access(actor, scope)
  requireThat(s && !s.archived)
  const { groups, aliases } = phrases(s, text, !!before)
  if (!groups.length) return []
  const terms = groups.flat()
  const rows = all(
    `SELECT 'decision' kind,id,version,body text,(SELECT at FROM note_history h WHERE h.note=notes.id AND h.version=notes.version) recorded FROM notes WHERE scope=? AND body IS NOT NULL
  UNION ALL SELECT 'document',d.id,d.head,d.title||char(10)||r.body,(SELECT at FROM revision_info v WHERE v.doc=d.id AND v.version=d.head) FROM documents d JOIN revisions r ON d.id=r.doc AND d.head=r.version WHERE d.space=? AND r.body IS NOT NULL
  UNION ALL SELECT 'message',m.id,1,m.text,m.at FROM messages m WHERE m.scope=? AND m.text IS NOT NULL AND (m.protected IS NULL OR m.protected=m.scope)
  AND (? IS NULL OR m.rowid<(SELECT rowid FROM messages WHERE job=?))
  AND NOT EXISTS(SELECT 1 FROM notes n WHERE n.source=m.id)
  AND NOT EXISTS(SELECT 1 FROM suppressed x WHERE x.job=m.job)`,
    scope,
    scope,
    scope,
    before ?? null,
    before ?? null,
  )
  const index = new Database(':memory:')
  let hits: any[]
  try {
    index.exec('CREATE VIRTUAL TABLE docs USING fts5(body)')
    const insert = index.prepare('INSERT INTO docs(rowid,body) VALUES(?,?)')
    index.transaction(() => rows.forEach((r, i) => insert.run(i + 1, r.text)))()
    hits = index
      .query('SELECT rowid FROM docs WHERE docs MATCH ? ORDER BY rank LIMIT 20')
      .all(
        groups
          .map((g) => '(' + g.map((t) => '"' + t + '"').join(' OR ') + ')')
          .join(before ? ' OR ' : ' AND '),
      )
      .map((r: any) => rows[r.rowid - 1])
  } catch (e) {
    if (!String(e).includes('no such module: fts5')) throw e
    hits = rows
      .filter((r) => {
        const normalized = ' ' + words(r.text).join(' ') + ' '
        const match = (group: string[]) => group.some((t) => normalized.includes(' ' + t + ' '))
        return before ? groups.some(match) : groups.every(match)
      })
      .slice(0, 20)
  } finally {
    index.close()
  }
  return hits.map((r) => {
    const lower = r.text.toLowerCase()
    const at = Math.max(
      0,
      terms.reduce((earliest, t) => {
        const i = lower.indexOf(t)
        return i < 0 ? earliest : Math.min(earliest, i)
      }, r.text.length) - 120,
    )
    const snippet = r.text.slice(at, at + 500)
    // Never hand a model a roster of aliases. Explain only the names it
    // already sees in the question or this particular authorized excerpt.
    const hit = { ...r, text: snippet, at }
    if (!before || !aliases.length) return hit
    const visible = [text, snippet].map((part) => ' ' + words(part).join(' ') + ' ')
    const formerNames = aliases.filter((name) => {
      const label = words(name).join(' ')
      return name !== s.name && label && visible.some((part) => part.includes(' ' + label + ' '))
    })
    return formerNames.length ? { ...hit, space: { currentName: s.name, formerNames } } : hit
  })
}

export function versions(actor: string, scope: string, note: string) {
  access(actor, scope)
  return all(
    `SELECT v.version,v.body,v.at,p.name FROM note_history v JOIN notes n ON n.id=v.note JOIN people p ON p.id=v.actor WHERE n.scope=? AND n.body IS NOT NULL AND n.id=? ORDER BY v.version DESC`,
    scope,
    word(note),
  )
}
export function suppress(note: string) {
  // Legacy answers predate the evidence ledger. Suppress conservatively in this scope.
  run(
    `INSERT OR IGNORE INTO suppressed
  SELECT id FROM jobs WHERE source=(SELECT scope FROM notes WHERE id=?)
  AND usage IS NOT NULL AND json_extract(usage,'$.sources') IS NULL`,
    note,
  )
  run(
    `WITH RECURSIVE affected(job) AS (
    SELECT job FROM evidence WHERE ref=?
    UNION SELECT e.job FROM evidence e JOIN affected a ON a.job=e.ref
  ) INSERT OR IGNORE INTO suppressed SELECT job FROM affected`,
    note,
  )
}
export function reference(actor: string, scope: string, key: string) {
  const job = one(
    `SELECT * FROM jobs WHERE id=? AND actor=? AND scope=? AND state IN ('ready','verified','waiting','partial')
    AND NOT EXISTS(SELECT 1 FROM suppressed WHERE job=jobs.id)`,
    key,
    actor,
    scope,
  )
  requireThat(
    job &&
      (job.source === actor || one('SELECT 1 FROM members WHERE person=? AND space=?', actor, job.source)),
    'That result is no longer available.',
    409,
  )
  requireThat(!access(actor, job.source).archived)
  return job
}
export function excerpt(job: any, prompt: string) {
  const findings = JSON.parse(job.findings)
  if (!findings && job.kind !== 'changes') return job.detail
  const match = prompt.match(
    /\b(first|second|third|fourth|fifth|\d+)(?:st|nd|rd|th)?\s+(?:finding|item|point|result|change|one)\b|\b(?:finding|item|point|result|change|one)\s*#?(\d+)\b/i,
  )
  const ordinal = match?.[1]?.toLowerCase()
  const anchor =
    match &&
    (['first', 'second', 'third', 'fourth', 'fifth'].indexOf(ordinal!) + 1 || Number(ordinal || match[2]))
  if (job.kind === 'changes') return [changeResult(job, anchor || 0)]
  const selected = match ? findings.filter((f: any) => f.anchor === anchor) : findings
  requireThat(selected.length, 'That finding does not exist.', 409)
  return selected.map((f: any) => {
    const d = one('SELECT head FROM documents WHERE id=? AND space=?', f.document, job.source)
    requireThat(d, 'That result is no longer available.', 409)
    return { ...f, outdated: d.head !== f.revision }
  })
}
