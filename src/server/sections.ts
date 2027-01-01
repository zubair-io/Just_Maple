import { verifyFindings } from './work'
import { all, hash, one, requireThat, run } from './store'

type Document = { id: string; head: number; title: string; body: string }
type Part = {
  document: string
  revision: number
  digest: string
  start: number
  end: number
  index: number
  length: number
}
// Track both JS string indices for slicing and byte offsets for citations.
// Prefer Markdown boundaries, falling back to complete Unicode code points.
function sections(doc: Document, limit: number) {
  const parts: Part[] = []
  const digest = hash(doc.body)
  let index = 0,
    start = 0
  while (index < doc.body.length) {
    let end = index,
      paragraph = 0,
      heading = 0,
      space = 0,
      size = 0
    while (end < doc.body.length) {
      const char = String.fromCodePoint(doc.body.codePointAt(end)!)
      size += Buffer.byteLength(JSON.stringify(char)) - 2
      if (size > limit) break
      end += char.length
      if (size > limit / 2) {
        if (/\s/u.test(char)) space = end
        if (char === '\n' && doc.body[end - 2] === '\n') paragraph = end
        if (char === '\n' && doc.body[end] === '#') heading = end
      }
    }
    if (end < doc.body.length) end = heading || paragraph || space || end
    requireThat(end > index, 'Review instruction leaves no room for evidence.', 409)
    const length = end - index
    const next = start + Buffer.byteLength(doc.body.slice(index, end))
    parts.push({
      document: doc.id,
      revision: doc.head,
      digest,
      start,
      end: next,
      index,
      length,
    })
    index = end
    start = next
  }
  return parts
}
export function planReview(j: any, docs: Document[]) {
  const remaining = 23000 - Buffer.byteLength(JSON.stringify(j.prompt))
  requireThat(remaining >= 2048, 'Shorten the review instruction. No text was omitted.', 409)
  // Yield sooner on a shared endpoint. A stored checkpoint pins its original
  // partition, including reviews begun with either earlier byte limit.
  const partition = (limit: number) => docs.flatMap((doc) => sections(doc, Math.min(limit, remaining - 1024)))
  const fingerprint = (parts: Part[]) => hash(JSON.stringify([j.actor, j.source, j.prompt, parts]))
  let parts = partition(500)
  const previous = all('SELECT * FROM review_parts WHERE job=? ORDER BY ordinal', j.id)
  if (previous.length && previous[0].manifest !== fingerprint(parts)) {
    for (const oldLimit of [400, 700, 1200, 5000]) {
      const candidate = partition(oldLimit)
      if (previous[0].manifest === fingerprint(candidate)) {
        parts = candidate
        break
      }
    }
  }
  const manifest = fingerprint(parts)
  requireThat(
    previous.every((r, i) => r.ordinal === i && r.manifest === manifest),
    'Review inputs changed. Request a new review.',
    409,
  )
  requireThat(previous.length < parts.length, 'Review checkpoint is unavailable', 409)
  const part = parts[previous.length]
  function slice(p: Part) {
    const original = docs.find((d) => d.id === p.document)!
    return {
      ...original,
      body: original.body.slice(p.index, p.index + p.length),
    }
  }
  for (const [i, row] of previous.entries()) {
    const evidence = JSON.parse(row.evidence)
    const checked = verifyFindings({ findings: evidence }, [slice(parts[i])])
    requireThat(
      JSON.stringify(absolute(checked, parts[i])) === row.evidence,
      'Stored quotes could not be verified. Request a new review.',
      409,
    )
  }
  const input = slice(part)
  requireThat(input.body.trim().length, 'Section has no quotable text. Check document spacing.', 409)
  return { input, part, parts, manifest, previous }
}
type Plan = ReturnType<typeof planReview>
function absolute(findings: any[], part: Part) {
  return findings.map((f) => ({
    ...f,
    start: part.start + f.start,
    end: part.start + f.end,
    digest: part.digest,
  }))
}
function checkpoint(j: any, attempt: string, plan: Plan, findings: any[], usage: any) {
  const { part, parts, previous, manifest } = plan
  const evidence = absolute(findings, part)
  run(
    'INSERT INTO review_parts VALUES(?,?,?,?,?,?)',
    j.id,
    previous.length,
    j.generation,
    manifest,
    JSON.stringify(evidence),
    JSON.stringify(usage),
  )
  const count = previous.length + 1
  if (count < parts.length) {
    requireThat(
      run(
        `UPDATE jobs SET state='queued',generation=generation+1,attempt=NULL,detail=?,updated=?
     WHERE id=? AND generation=? AND attempt=? AND state='running'`,
        count + ' of ' + parts.length + ' sections checked',
        Date.now(),
        j.id,
        j.generation,
        attempt,
      ).changes,
    )
    return null
  }
  const rows = [
    ...previous.map((r) => ({
      evidence: JSON.parse(r.evidence),
      usage: JSON.parse(r.usage),
    })),
    { evidence, usage },
  ]
  const combined = rows.flatMap((r) => r.evidence).map((f, i) => ({ ...f, anchor: i + 1 }))
  const total = (key: string, group = rows) =>
    group.every((r) => Number.isSafeInteger(r.usage[key])) ? group.reduce((n, r) => n + r.usage[key], 0) : null
  const byModel = [...new Set(rows.map((r) => r.usage.model))].map((model) => {
    const group = rows.filter((r) => r.usage.model === model)
    return {
      model,
      sections: group.length,
      input: total('input', group),
      output: total('output', group),
    }
  })
  const coverage = parts.map(({ document, revision, start, end, digest }, i) => ({
    document,
    revision,
    start,
    end,
    digest,
    model: rows[i].usage.model,
  }))
  return {
    findings: combined,
    usage: {
      ...usage,
      input: total('input'),
      output: total('output'),
      elapsed: total('elapsed'),
      coverage,
      byModel,
    },
  }
}
export function publishAttempt(
  j: any,
  attempt: string,
  plan: Plan | null,
  findings: any[] | null,
  usage: any,
  answer: string,
) {
  if (
    !one(
      "SELECT 1 FROM jobs WHERE id=? AND generation=? AND attempt=? AND state='running'",
      j.id,
      j.generation,
      attempt,
    )
  )
    return
  if (plan) {
    const checked = checkpoint(j, attempt, plan, findings!, usage)
    if (!checked) return
    // The durable result now contains the full evidence. Expired approvals
    // must be able to start a fresh review without stale partial rows.
    run('DELETE FROM review_parts WHERE job=?', j.id)
    findings = checked.findings
    usage = checked.usage
  }
  const detail = findings ? findings.length + ' source quotes matched · conclusions unreviewed' : answer
  requireThat(
    run(
      `UPDATE jobs SET state=?,detail=?,findings=?,usage=?,updated=? WHERE id=? AND attempt=? AND state='running' AND generation=?`,
      plan && j.target ? 'waiting' : 'ready',
      detail,
      JSON.stringify(findings),
      JSON.stringify(usage),
      Date.now(),
      j.id,
      attempt,
      j.generation,
    ).changes,
  )
}
