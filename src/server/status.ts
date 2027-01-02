import { checkedRevision, transferProof } from './transfer-proof'
import { all, append, db, one, run } from './store'

// Store references and the state at the time of the question. The visible result is rebuilt from authorized records
// so a chat transcript cannot preserve access to a revoked Space.
db.exec('CREATE TABLE IF NOT EXISTS status_requests(message TEXT PRIMARY KEY, jobs TEXT)')
export function requestStatus(actor: string, scope: string, text: string) {
  const jobs = all(
    `SELECT j.id,j.generation,j.state FROM jobs j
    WHERE j.scope=? AND j.actor=? AND NOT EXISTS (SELECT 1 FROM suppressed WHERE job=j.id)
    AND (j.source=? OR EXISTS(SELECT 1 FROM members WHERE space=j.source AND person=?))
    AND (j.target IS NULL OR EXISTS(SELECT 1 FROM members WHERE space=j.target AND person=?))
    ORDER BY j.updated DESC,j.rowid DESC LIMIT 5`,
    scope,
    actor,
    actor,
    actor,
    actor,
  )
  const message = append(actor, scope, text, null, jobs.length ? null : 'No recent work here.')
  if (jobs.length) run('INSERT INTO status_requests VALUES(?,?)', message, JSON.stringify(jobs))
  return { message }
}

function evidence(j: any) {
  const r = j.receipt
  if (r?.verifier === 'notebook-checklist-v1') {
    const proof = transferProof(j.doc, r.version, j.target)
    if (!proof?.verified)
      return { detail: 'I could not verify the saved Notebook page. Check the destination before relying on it.' }
    const page = one(`SELECT p.head,s.name destination FROM notebook_pages p
      JOIN notebooks n ON n.id=p.notebook JOIN spaces s ON s.id=n.space WHERE p.id=? AND n.space=?`,
    j.doc, j.target)
    const newer = page?.head > r.version ? ' A newer page revision exists.' : ''
    return { detail: `${proof.savedBy} saved ${r.count} approved item${r.count === 1 ? '' : 's'} in ${page.destination}. Notebook revision ${r.version} matches the checked copy.${newer}`,
      link: { scope: j.target, doc: j.doc, version: r.version, kind: 'page' } }
  }
  const revision = checkedRevision(j)
  if (!revision) {
    return { detail: 'I could not verify the saved revision. Check the destination before relying on it.' }
  }
  const newer = revision.head > r.version ? ' Revision ' + revision.head + ' is newer.' : ''
  const quality = j.quality?.review
  const verdict = quality
    ? quality.verdict === 'changes'
      ? 'Conclusions need changes'
      : 'Conclusions reviewed'
    : 'Conclusions unreviewed'
  return {
    detail:
      revision.name +
      ' saved ' +
      r.count +
      ' approved item' +
      (r.count === 1 ? '' : 's') +
      ' in ' +
      revision.destination +
      '. Revision ' +
      r.version +
      ' matches the checked copy.' +
      newer,
    judgment:
      verdict +
      (j.quality?.accepted ? ' and accepted.' : '.') +
      (j.checked?.accepted ? ' Revision ' + r.version + ' accepted.' : ''),
    link: { scope: j.target, doc: j.doc, version: r.version },
  }
}
type Observation = { id: string; state: string; generation: number }
function current(j: any, names: Map<string, string>, observed: Observation) {
  const title =
    j.name +
    ' requested ' +
    (j.kind === 'changes' ? 'recent document changes' : j.kind === 'review' ? 'a review' : 'an answer') +
    (j.source === j.actor ? '' : ' in ' + names.get(j.source))
  if (j.generation !== observed.generation || j.state !== observed.state) {
    const history: Record<string, string> = {
      queued: 'It was waiting for a worker.',
      running: 'It was running.',
      waiting: 'It was waiting for a sharing decision.',
      conflict: 'An edit needed resolution.',
      partial: 'The review stayed private.',
      cancelled: 'It had stopped.',
      ready: 'The result was ready.',
      blocked: 'The request was blocked.',
      verified: 'The earlier save was checked.',
    }
    return { id: j.id, title, detail: history[observed.state] || 'The request has since changed.' }
  }
  const summary: Record<string, string> = {
    queued: 'Waiting for a worker.',
    running: 'Working on it.',
    waiting: 'Choose what to share or keep the review private.',
    conflict: 'An editor needs to resolve a change in the destination.',
    partial: 'Review kept private. Nothing shared.',
    cancelled: j.detail,
    ready:
      j.kind === 'changes' ? 'Revision list ready.' : j.kind === 'review' ? 'Review ready.' : 'Answer ready.',
    blocked: j.detail,
  }
  return {
    id: j.id,
    title,
    ...(j.state === 'verified'
      ? evidence(j)
      : { detail: j.queue || summary[j.state] || 'Check the request for an update.' }),
  }
}
export function withStatus(messages: any[], jobs: any[], spaces: any[]) {
  const names = new Map<string, string>(spaces.map((s) => [s.id, s.name]))
  const visible = new Map(jobs.map((j) => [j.id, j]))
  const cached = new Map<string, ReturnType<typeof current>>()
  return messages.map(({ statusIds, ...m }) => {
    if (!statusIds) return m
    const status = []
    for (const observed of JSON.parse(statusIds) as Observation[]) {
      const { id } = observed
      const j = visible.get(id)
      if (!j) continue
      const key = JSON.stringify(observed)
      if (!cached.has(key)) cached.set(key, current(j, names, observed))
      status.push(cached.get(key))
    }
    return { ...m, status }
  })
}
