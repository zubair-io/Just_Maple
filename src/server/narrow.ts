import { correctReview } from './review-decisions'
import { all, append, db, one, requireThat, run } from './store'

// Persist only references. Resolve the labels from currently visible Spaces
// and never bind a delayed click to a newer generation.
db.exec(`CREATE TABLE IF NOT EXISTS narrowing(message TEXT PRIMARY KEY,position INTEGER,candidates TEXT);
 CREATE TRIGGER IF NOT EXISTS forget_narrowing AFTER UPDATE OF text ON messages WHEN NEW.text IS NULL
 BEGIN DELETE FROM narrowing WHERE message=NEW.id; END;`)

const positions = [
  'last',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
]
export function requestNarrowing(actor: string, text: string, reader?: string) {
  const match =
    /^(?:(?:actually|instead|sorry|no)[, ]+)?(?:please )?(?:(?:only|just) (?:review|check|read)|(?:review|check|read) (?:only|just)) (?:the )?(?:(\w+) (?:document|doc|file)|(?:document|doc|file) #?(\d+))(?: (?:only|instead|please))?[.! ]*$/i.exec(
      text,
    )
  if (!match) return
  const term = (match[1] || match[2]).toLowerCase()
  const position = /^[1-9]\d{0,3}(?:st|nd|rd|th)?$/.test(term) ? parseInt(term, 10) : positions.indexOf(term)
  if (position < 0) return
  const candidates = all(
    `SELECT j.id,j.generation FROM jobs j JOIN spaces s ON s.id=j.source
 JOIN members m ON m.space=s.id AND m.person=j.actor
 WHERE j.actor=? AND j.scope=j.actor AND j.kind='review' AND j.state IN ('running','queued','waiting')
 AND (? IS NULL OR j.source=?) AND s.archived=0 AND s.epoch=j.epoch
 AND json_array_length(j.inputs,'$.docs')>=? AND json_extract(j.inputs,'$.reply') IS NULL
 AND NOT EXISTS(SELECT 1 FROM suppressed WHERE job=j.id)
 AND (j.target IS NULL OR EXISTS(SELECT 1 FROM members WHERE space=j.target AND person=j.actor))
 ORDER BY j.updated DESC,j.rowid DESC LIMIT 7`,
    actor,
    reader ?? null,
    reader ?? null,
    Math.max(position, 2),
  )
  const answer = !candidates.length
    ? 'No active review can be narrowed to that document. Nothing changed.'
    : candidates.length > 6
      ? 'Several reviews match. Open the review you mean and choose Correct review. Nothing changed.'
      : null
  const message = append(actor, actor, text, null, answer)
  if (!answer) run('INSERT INTO narrowing VALUES(?,?,?)', message, position, JSON.stringify(candidates))
  return { message }
}

function choices(request: any) {
  return JSON.parse(request.candidates) as { id: string; generation: number }[]
}

export function withCorrections(messages: any[], jobs: any[]) {
  const visible = new Map(jobs.map((j) => [j.id, j]))
  return messages.map(({ position, candidates, ...m }) => {
    if (!candidates || m.removed) return m
    const corrections = choices({ candidates }).flatMap((c) => {
      const j = visible.get(c.id)
      if (
        !j?.reviewScope ||
        j.generation !== c.generation ||
        !['running', 'queued', 'waiting'].includes(j.state)
      )
        return []
      const docs = j.reviewScope.docs
      return [
        {
          ...c,
          source: j.source,
          target: j.target,
          created: j.created,
          prompt: j.prompt,
          document: docs[position ? position - 1 : docs.length - 1],
        },
      ]
    })
    return corrections.length
      ? { ...m, corrections }
      : { ...m, answer: 'Those reviews have changed or are unavailable. Nothing was replaced.' }
  })
}

export function narrow(actor: string, b: any) {
  const request = one(
    `SELECT n.* FROM narrowing n JOIN messages m ON m.id=n.message
 WHERE n.message=? AND m.actor=? AND m.scope=? AND m.text IS NOT NULL`,
    b.message,
    actor,
    actor,
  )
  requireThat(b.scope === actor && request, 'This choice is no longer available.', 409)
  if (b.id !== null) {
    requireThat(
      choices(request).some((c) => c.id === b.id && c.generation === b.generation),
      'Choose a listed review.',
      409,
    )
    const j = one('SELECT * FROM jobs WHERE id=? AND generation=? AND actor=?', b.id, b.generation, actor)
    requireThat(j, 'Review changed. Check the latest result.', 409)
    const docs = JSON.parse(j.inputs).docs
    correctReview(actor, {
      scope: actor,
      id: j.id,
      generation: j.generation,
      target: j.target,
      targetEpoch: j.targetEpoch,
      docs: [docs[request.position ? request.position - 1 : docs.length - 1].id],
    })
  }
  run('DELETE FROM narrowing WHERE message=?', b.message)
  run(
    'UPDATE messages SET answer=? WHERE id=?',
    b.id === null ? 'Kept the original review.' : 'Requested a fresh check in the original review.',
    b.message,
  )
  return { message: b.message }
}
