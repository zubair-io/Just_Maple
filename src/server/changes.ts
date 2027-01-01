import { all, append, id, one, requireThat, run } from './store'

// A private change list is a receipt for a bounded query. Keep the order and
// revision keys, never a second copy of the document or its previous body.
export function listChanges(actor: string, space: any, prompt: string) {
  const sources = all(
    `SELECT r.doc id,r.version,'revision' kind FROM revisions r
    JOIN documents d ON d.id=r.doc WHERE d.space=? AND r.body IS NOT NULL AND (r.version=1 OR EXISTS(SELECT 1 FROM revisions prev WHERE prev.doc=r.doc AND prev.version=r.version-1 AND prev.body IS NOT NULL)) ORDER BY r.rowid DESC LIMIT 5`,
    space.id,
  )
  if (!sources.length)
    return { message: append(actor, actor, prompt, null, 'No document revisions yet.', space.id) }
  for (const ref of sources) {
    const r = one(
      `SELECT v.body,p.body previous FROM revisions v
      LEFT JOIN revisions p ON p.doc=v.doc AND p.version=v.version-1 WHERE v.doc=? AND v.version=?`,
      ref.id,
      ref.version,
    )
    requireThat(r && (ref.version === 1 || r.previous !== null), 'Change history incomplete.', 409)
    Object.assign(ref, range(r.previous ?? '', r.body))
  }
  const key = id(),
    now = Date.now()
  run(
    `INSERT INTO jobs(id,actor,scope,source,kind,prompt,state,generation,created,updated,detail,epoch,inputs,usage)
    VALUES(?,?,?,?,'changes',?,'ready',1,?,?,?,?,?,?)`,
    key,
    actor,
    actor,
    space.id,
    prompt,
    now,
    now,
    'Recent document changes in ' + space.name,
    space.epoch,
    '{}',
    JSON.stringify({ sources }),
  )
  append(actor, actor, prompt, key, null, space.id)
  return { job: key }
}

// Find the common prefix and suffix once. Repeated snapshots read just the
// bounded changed range, aligned to complete UTF-8 code points.
function range(old: string, current: string) {
  const before = Buffer.from(old),
    after = Buffer.from(current)
  const continuation = (byte: number) => (byte & 192) === 128
  let start = 0,
    end = 0
  const min = Math.min(before.length, after.length)
  while (start < min && before[start] === after[start]) start++
  while (start > 0 && continuation(before[start])) start--
  while (end < min - start && before[before.length - end - 1] === after[after.length - end - 1]) end++
  while (end > 0 && continuation(before[before.length - end])) end--
  function clip(buffer: Buffer) {
    const last = buffer.length - end
    let stop = Math.min(last, start + 1600)
    while (stop > start && continuation(buffer[stop])) stop--
    return { length: stop - start, short: stop < last }
  }
  return { start: start + 1, removed: clip(before), added: clip(after) }
}

function lookup(job: any, anchor: number) {
  const ref = JSON.parse(job.usage).sources[anchor - 1]
  requireThat(ref?.kind === 'revision', 'Choose a numbered change from the list.', 409)
  const r = one(
    `SELECT d.title,d.head,p.name author,i.at,i.restored,prev.version previous,
      CAST(substr(CAST(v.body AS BLOB),?,?) AS TEXT) added,
      CAST(substr(CAST(prev.body AS BLOB),?,?) AS TEXT) removed
    FROM documents d JOIN revisions v ON v.doc=d.id JOIN people p ON p.id=v.actor
    LEFT JOIN revision_info i ON i.doc=v.doc AND i.version=v.version
    LEFT JOIN revisions prev ON prev.doc=v.doc AND prev.version=v.version-1
    WHERE d.space=? AND d.id=? AND v.version=?`,
    ref.start,
    ref.added.length,
    ref.start,
    ref.removed.length,
    job.source,
    ref.id,
    ref.version,
  )
  if (!r || (ref.version !== 1 && r.previous === null)) return null
  return {
    anchor,
    document: ref.id,
    revision: ref.version,
    title: r.title,
    author: r.author,
    at: r.at,
    restored: r.restored,
    outdated: r.head !== ref.version,
    added: (r.added ?? '') + (ref.added.short ? '…' : ''),
    removed: (r.removed ?? '') + (ref.removed.short ? '…' : ''),
  }
}

export function changeResult(job: any, anchor: number) {
  const result = lookup(job, anchor)
  requireThat(result, 'That change is no longer available.', 409)
  return result
}

export function visibleChanges(job: any) {
  if (job.kind !== 'changes') return
  return JSON.parse(job.usage)
    .sources.map((_: unknown, i: number) => lookup(job, i + 1))
    .filter(Boolean)
}

export function changeQuestion(text: string, name: string) {
  const q = text
    .toLowerCase()
    .replace(/[?.! ]+$/, '')
    .trim()
  return [
    'what changed',
    'what has changed',
    "what's changed",
    'what’s changed',
    'show recent changes',
    'recent changes',
    'what changed recently',
  ].some((phrase) =>
    [
      phrase,
      phrase + ' in ' + name.toLowerCase(),
      phrase + ' in @' + name.toLowerCase(),
      '@' + name.toLowerCase() + ' ' + phrase,
    ].includes(q),
  )
}
