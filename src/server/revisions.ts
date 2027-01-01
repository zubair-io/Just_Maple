import { transferProof } from './transfer-proof'
import { access, id, one, run, requireThat, save, word } from './store'

export function revision(actor: string, doc: string, version?: number) {
  const d = one('SELECT * FROM documents WHERE id=?', doc)
  requireThat(d)
  access(actor, d.space)
  const r = one(
    `SELECT r.version,r.body,r.actor,p.name AS author,i.at,i.restored
   FROM revisions r JOIN people p ON p.id=r.actor
   LEFT JOIN revision_info i ON r.doc=i.doc AND r.version=i.version
   WHERE r.doc=? AND r.version=?`,
    doc,
    version ?? d.head,
  )
  requireThat(r, 'Revision unavailable')
  if(r.body===null)return {...d,...r,body:'',removed:true,why:null}
  return { ...d, ...r, why: transferProof(doc, r.version, d.space) }
}

// Called from the command transaction. The client can choose a source,
// but cannot supply replacement text for a historical revision.
export function restore(actor: string, b: any) {
  access(actor, b.scope, 'editor')
  const doc = word(b.id)
  requireThat(
    Number.isSafeInteger(b.from) && b.from > 0 && b.from < b.base && b.body === undefined,
    'Choose an earlier revision',
    400,
  )
  const selected = revision(actor, doc, b.from)
  requireThat(selected.space === b.scope && !selected.removed)
  const version = save(actor, b.scope, doc, b.base, selected.title, selected.body, id())
  run('UPDATE revision_info SET restored=? WHERE doc=? AND version=?', b.from, doc, version)
  const head = revision(actor, doc)
  requireThat(
    head.head === b.base + 1 &&
      head.version === version &&
      head.body === selected.body &&
      head.restored === b.from &&
      head.actor === actor,
    'Restore check failed',
    409,
  )
  return { id: doc, version, from: b.from }
}
