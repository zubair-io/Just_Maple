import { access, hash, one, requireThat } from './store'

// Use the same persisted check for status, private explanations and history.
// The result here is internal. Only the explicit public fields below may
// cross a Space boundary.
export function checkedRevision(j: any) {
  const r = j.receipt
  if (!r || r.verifier !== 'checklist-v1' || r.doc !== j.doc || r.requester !== j.actor) return null
  const saved = one(
    `SELECT v.body,v.actor,p.name,d.head,s.name destination,c.result
    FROM revisions v JOIN documents d ON d.id=v.doc JOIN spaces s ON s.id=d.space
    JOIN people p ON p.id=v.actor JOIN checklist_checks c ON c.job=v.operation
    WHERE v.operation=? AND c.generation=? AND v.doc=? AND v.version=? AND d.space=?`,
    j.id,
    j.generation,
    j.doc,
    r.version,
    j.target,
  )
  if (
    !saved ||
    saved.actor !== r.actor ||
    saved.result !== JSON.stringify(r) ||
    hash(saved.body) !== r.digest
  )
    return null
  return saved
}

function checkedNotebookRevision(j: any) {
  const r = j.receipt
  if (!r || r.verifier !== 'notebook-checklist-v1' || r.doc !== j.doc ||
    r.requester !== j.actor) return null
  const saved = one(`SELECT v.tree,v.actor,p.name,n.space,c.result,o.result operation
    FROM notebook_revisions v JOIN notebook_pages page ON page.id=v.page
    JOIN notebooks n ON n.id=page.notebook JOIN people p ON p.id=v.actor
    JOIN checklist_checks c ON c.job=? JOIN notebook_operations o ON o.id=?
    WHERE v.page=? AND v.version=? AND n.space=? AND c.generation=?`,
  j.id, j.id + ':page', j.doc, r.version, j.target, j.generation)
  if (!saved?.tree || saved.actor !== r.actor || saved.result !== JSON.stringify(r) ||
    hash(saved.tree) !== r.digest) return null
  const operation = JSON.parse(saved.operation)
  return operation.id === j.doc && operation.version === r.version ? saved : null
}

// Called after checking current document membership. The receiving Space
// learns what changed there, even when the requester also owns other Spaces.
export function transferProof(doc: string, version: number, space: string) {
  const j = one(
    `SELECT j.id,j.actor,j.doc,j.target,j.generation,j.receipt,p.name requester
 FROM revisions r JOIN jobs j ON j.id=r.operation JOIN people p ON p.id=j.actor
 WHERE r.doc=? AND r.version=? AND j.state='verified' AND j.target=? AND j.doc=r.doc`,
    doc,
    version,
    space,
  )
  if (!j) {
    const pageJob = one(`SELECT j.id,j.actor,j.doc,j.target,j.generation,j.receipt,p.name requester
      FROM jobs j JOIN people p ON p.id=j.actor
      WHERE j.doc=? AND j.target=? AND j.state='verified'
      AND json_extract(j.receipt,'$.verifier')='notebook-checklist-v1'
      AND json_extract(j.receipt,'$.version')=?`, doc, space, version)
    if (!pageJob) return null
    const receipt = JSON.parse(pageJob.receipt)
    const checked = checkedNotebookRevision({ ...pageJob, receipt })
    if (!checked) return { verified: false }
    return { verified: true, requester: pageJob.requester,
      savedBy: checked.name, version, base: receipt.base, count: receipt.count }
  }
  const receipt = JSON.parse(j.receipt)
  const checked = receipt?.version === version && checkedRevision({ ...j, receipt })
  if (!checked) return { verified: false }
  return {
    verified: true,
    requester: j.requester,
    savedBy: checked.name,
    version,
    base: receipt.base,
    count: receipt.count,
  }
}

// A message in the destination can explain only the local revision. Never
// follow it back into the sender's job, even for a member of both Spaces.
export function explainTransfer(actor: string, kind: string, key: string) {
  const message = kind === 'messages' ? one('SELECT scope,job FROM messages WHERE id=?', key) : null
  if (kind === 'messages') {
    requireThat(message)
    access(actor, message.scope)
    if (!message.job) {
      const ref = one('SELECT doc,version FROM transfer_messages WHERE message=?', key)
      requireThat(ref)
      const proof = transferProof(ref.doc, ref.version, message.scope)
      requireThat(proof)
      return proof
    }
  }
  const j = one(
    `SELECT j.id,j.actor,j.scope,j.generation,j.doc,j.receipt,j.target,j.source,p.name requester
 FROM jobs j JOIN people p ON p.id=j.actor
 WHERE j.id=? AND j.actor=? AND j.scope=? AND j.state='verified' AND j.target IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM suppressed WHERE job=j.id)`,
    message?.job ?? key,
    actor,
    actor,
  )
  requireThat(j)
  const source = access(actor, j.source)
  const target = access(actor, j.target)
  const receipt = JSON.parse(j.receipt)
  const proof = transferProof(j.doc, receipt.version, target.id)
  requireThat(proof)
  if (!proof.verified) return proof
  return { ...proof, source: source.name, target: target.name }
}
