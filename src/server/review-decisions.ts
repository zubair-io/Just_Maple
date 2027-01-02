import { access, all, db, documentHeads, id, one, requireThat, run } from './store'
import { notebookReviewInputs } from './notebook-input'
import { notebookHost } from './notebook-plugin'
import { notebookDestination } from './notebook-target'

export const reviewLifetime = 24 * 60 * 60 * 1000

// A decision belongs to one person and one preview generation. Never copy
// text, selected anchors, or the model payload into the attention record.
db.exec(`
CREATE TABLE IF NOT EXISTS review_decisions(
 job TEXT NOT NULL, generation INTEGER NOT NULL, actor TEXT NOT NULL,
 expires INTEGER NOT NULL, state TEXT NOT NULL,
 PRIMARY KEY(job,generation));
CREATE INDEX IF NOT EXISTS due_review ON review_decisions(expires) WHERE state='pending';
INSERT OR IGNORE INTO review_decisions
 SELECT id,generation,actor,updated+${reviewLifetime},'pending' FROM jobs WHERE state='waiting';
INSERT OR IGNORE INTO review_decisions
 SELECT id,generation,actor,updated+${reviewLifetime},'expired' FROM jobs
 WHERE state='blocked' AND detail='Approval expired. Review again.' AND target IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS preview_ready AFTER UPDATE OF state ON jobs
 WHEN new.state='waiting' AND old.state!='waiting' BEGIN
 INSERT INTO review_decisions VALUES(new.id,new.generation,new.actor,new.updated+${reviewLifetime},'pending');
 END;
CREATE TRIGGER IF NOT EXISTS preview_closed AFTER UPDATE OF state ON jobs
 WHEN old.state='waiting' AND new.state!='waiting' BEGIN
 UPDATE review_decisions SET state=CASE new.state WHEN 'partial' THEN 'declined'
  WHEN 'disclosed' THEN 'consumed' ELSE 'invalidated' END
 WHERE job=old.id AND generation=old.generation AND state='pending';
 END;
`)

export function reviewDecision(j: any, actor: string) {
  if (j.actor !== actor || !j.target || !['blocked', 'waiting'].includes(j.state)) return
  return one(
    'SELECT state,expires FROM review_decisions WHERE job=? AND generation=? AND actor=?',
    j.id,
    j.generation,
    actor,
  )
}

export function expireReviews(now = Date.now()) {
  if (!one("SELECT 1 FROM review_decisions WHERE state='pending' AND expires<=? LIMIT 1", now)) return
  db.transaction(() => {
    for (const d of all(
      "UPDATE review_decisions SET state='expired' WHERE state='pending' AND expires<=? RETURNING job,generation",
      now,
    ))
      run(
        "UPDATE jobs SET state='blocked',detail='Approval expired. Nothing was shared.' WHERE id=? AND generation=? AND state='waiting'",
        d.job,
        d.generation,
      )
  })()
}

export function renewReview(actor: string, b: any) {
  const j = one(
    "SELECT * FROM jobs WHERE id=? AND actor=? AND scope=? AND generation=? AND state='blocked' AND kind='review'",
    b.id,
    actor,
    actor,
    b.generation,
  )
  requireThat(
    b.scope === actor &&
      j &&
      reviewDecision(j, actor)?.state === 'expired' &&
      !j.receipt &&
      !j.selected &&
      !one('SELECT 1 FROM suppressed WHERE job=?', j.id),
    'This review cannot be renewed.',
    409,
  )
  const source = access(actor, j.source, 'owner')
  const target = access(actor, j.target, 'editor')
  requireThat(
    !target.archived && target.epoch === j.targetEpoch,
    'Audience changed. Send a new request.',
    409,
  )
  requireThat(
    !source.archived && source.epoch === j.epoch && source.model && source.model === j.model,
    'Source permissions or model changed. Send a new request.',
    409,
  )
  const old = JSON.parse(j.inputs)
  const pages = old.pages ? notebookReviewInputs(actor, j.source, source.epoch)
    .filter(({ id }) => !old.limited || old.pages.some((saved: any) => saved.id === id))
    .map(({ id, head }) => ({ id, head })) : undefined
  if (old.pages && old.limited) requireThat(pages?.length === old.pages.length,
    'Notebook page set changed. Start a new review.', 409)
  const page = old.page ? notebookHost.invoke(actor, j.source, source.epoch,
    'notebooks', 'read', { page: old.page.id }) as any : undefined
  requireThat(!page?.removed, 'Notebook page content was removed.', 409)
  const docs = pages || page ? [] : documentHeads(j.source)
    .filter((d) => !old.limited || old.docs.some((a: any) => a.id === d.id))
    .map(({ id, head }) => ({ id, head }))
  requireThat(
    (pages?.length || page?.head || docs.length) &&
      (!old.limited || pages || page || docs.length === old.docs.length),
    'No source pages or Documents left to review.',
    409,
  )
  const dest = old.targetKind === 'page' ? notebookDestination(j.target) : one(
    "SELECT id,head FROM documents WHERE space=? AND title='Acceptance checklist' ORDER BY rowid LIMIT 1",
    j.target,
  )
  if (old.targetKind === 'page') notebookHost.authorize(actor, j.target, target.epoch,
    'notebooks', 'save')
  const inputs = { ...old, docs, pages, page: page ? { id: page.id, head: page.head } : undefined }
  run('DELETE FROM review_parts WHERE job=?', j.id)
  run(
    `UPDATE jobs SET generation=generation+1,state='queued',updated=?,detail='Fresh review queued',
 attempt=NULL,findings=NULL,usage=NULL,inputs=?,doc=?,base=? WHERE id=?`,
    Date.now(),
    JSON.stringify(inputs),
    (old.targetKind === 'page' ? dest?.page : dest?.id) || id(),
    dest?.head || 0,
    j.id,
  )
  return { generation: j.generation + 1 }
}

export function pendingDeadline(j: any) {
  const d = reviewDecision(j, j.actor)
  requireThat(d?.state === 'pending' && d.expires > Date.now(), 'Decision expired or already used', 409)
  return d.expires as number
}

// Called inside command's transaction. Keep the original user turn and
// reservations. Only the new generation can publish or request consent.
export function correctReview(actor: string, b: any) {
  const j = one(
    "SELECT * FROM jobs WHERE id=? AND actor=? AND scope=? AND generation=? AND kind='review' AND state IN ('queued','running','waiting')",
    b.id,
    actor,
    actor,
    b.generation,
  )
  requireThat(
    b.scope === actor && j && !j.selected && !j.receipt && !one('SELECT 1 FROM suppressed WHERE job=?', j.id),
    'Review changed. Check the latest result.',
    409,
  )
  if (j.state === 'waiting') pendingDeadline(j)
  const s = access(actor, j.source)
  requireThat(
    !s.archived && s.epoch === j.epoch && s.model && s.model === j.model,
    'Source changed. Start a new review.',
    409,
  )
  const target = b.target === null ? null : access(actor, b.target, 'editor')
  if (target)
    requireThat(
      s.role === 'owner' &&
        target.id !== actor &&
        target.id !== j.source &&
        !target.archived &&
        target.epoch === b.targetEpoch,
      'Check the destination again.',
      409,
    )
  const previous = JSON.parse(j.inputs)
  const references = previous.pages || (previous.page ? [previous.page] : previous.docs)
  const docs = references.filter((d: any) => Array.isArray(b.docs) && b.docs.includes(d.id))
  requireThat(
    !previous.reply &&
      docs.length &&
      docs.length === b.docs.length &&
      (docs.length !== references.length || b.target !== j.target),
    'Choose a different destination or fewer resources.',
    409,
  )
  const heads = previous.pages || previous.page
    ? notebookReviewInputs(actor, j.source, s.epoch)
    : documentHeads(j.source)
  requireThat(
    docs.every((d: any) => heads.some((h) => h.id === d.id && h.head === d.head)),
    'Source changed. Start a new review.',
    409,
  )
  const dest = target && (previous.targetKind === 'page' ? notebookDestination(target.id) :
    one(
      "SELECT id,head FROM documents WHERE space=? AND title='Acceptance checklist' ORDER BY rowid LIMIT 1",
      target.id,
    ))
  if (target && previous.targetKind === 'page') notebookHost.authorize(actor, target.id,
    target.epoch, 'notebooks', 'save')
  run('DELETE FROM review_parts WHERE job=?', j.id)
  run(
    `UPDATE jobs SET generation=generation+1,state='queued',updated=?,detail='Corrected review queued',
 attempt=NULL,findings=NULL,usage=NULL,inputs=?,target=?,targetEpoch=?,doc=?,base=? WHERE id=?`,
    Date.now(),
    JSON.stringify({ ...previous,
      docs: previous.pages || previous.page ? [] : docs,
      pages: previous.pages ? docs : undefined,
      page: previous.page ? docs[0] : undefined,
      limited: true }),
    target?.id ?? null,
    target?.epoch ?? null,
    (previous.targetKind === 'page' ? dest?.page : dest?.id) || id(),
    dest?.head || 0,
    j.id,
  )
  return { generation: j.generation + 1 }
}
