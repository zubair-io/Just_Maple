import { narrow, withCorrections } from './narrow'
import { correctReview, renewReview, reviewDecision } from './review-decisions'
import './erasure'
import { viewerLimit, viewerReads, setViewerLimit } from './viewer'
import { recoveryFor, pendingLoss } from './succession'
import { approve, adjust, spending } from './spending'
import { visibleChanges } from './changes'
import { withStatus } from './status'
import { assessments, judge } from './judgments'
import { visibleEditors } from './presence'
import { offerFor } from './ownership'
import { restore } from './revisions'
import { balance, queueDetail, measuredModels, ownedUsage } from './scheduler'
import { binding, ownedConnections, providerOwner } from './providers'
import { reference, suppress } from './memory'
import {
  access,
  all,
  db,
  event,
  hash,
  id,
  one,
  requireThat,
  run,
  save,
  secret,
  spaces,
  word,
  origin,
} from './store'
import { ask, checkReader, applyPatch, decline, share, stop, controllers } from './work'
import { reconcile } from './inference'
import { installNotebookForSpace, notebookHost } from './notebook-plugin'
import { notebookInput } from './notebook-input'
import { streamedAnswer } from './device-work'
import { codingHost } from './coding-plugin'

const publicPeople = (space: string) =>
  all('SELECT p.id,p.name,m.role FROM people p JOIN members m ON m.person=p.id WHERE m.space=?', space)
function providerActivity(space: string) {
  return all(`SELECT a.id,a.action,a.host,a.at,
    CASE WHEN m.person IS NULL THEN 'Former member' ELSE COALESCE(p.name,'Member') END name
    FROM provider_activity a LEFT JOIN people p ON p.id=a.actor
    LEFT JOIN members m ON m.space=a.space AND m.person=a.actor
    WHERE a.space=? ORDER BY a.id DESC LIMIT 6`, space).reverse().map((a) => {
      const detail = a.host ? ' (' + a.host + ')' : ''
      const verb: Record<string, string> = {
        share: 'shared a model connection', replace: 'changed the model connection',
        update: 'updated the model connection', unshare: 'stopped sharing the model connection',
        disconnect: 'disconnected the model connection',
        left: 'left; model connection access ended',
        transfer: 'transferred ownership; model connection access ended',
      }
      return { ...a, text: a.name + ' ' + (verb[a.action] || 'changed the model connection') + detail }
    })
}
export function snapshot(me: any, selected?: Set<string>) {
  reconcile()
  const actor = me.id
  const person = { id: actor, name: me.name, model: me.model, connections: ownedConnections(actor),
    providerUsage: ownedUsage(actor),
    modelSetupPending: !one('SELECT 1 FROM model_onboarding WHERE person=?', actor) }
  if (!me.active) return { person, pending: true }
  const list = spaces(actor)
  const allowed = [actor, ...list.map((s) => s.id)]
  const visible = [
    { id: actor, name: me.name + '’s Space', role: 'owner', model: me.model, epoch: 1 },
    ...list,
  ].filter((s) => !selected || selected.has(s.id))
  const sections = visible.map((s) => {
    const members = publicPeople(s.id)
    const connection = binding(s.id)
    const invitations =
      s.role === 'owner'
        ? all(
            'SELECT i.id,i.role,i.expires,i.claimant,p.name FROM invitations i LEFT JOIN people p ON i.claimant=p.id WHERE i.space=? AND i.expires>?',
            s.id,
            Date.now(),
          )
        : []
    const editing = visibleEditors(actor, s.id)
    const docs = all('SELECT id,title,head FROM documents WHERE space=?', s.id).map((d) => ({
      ...d,
      editors: editing.get(d.id) || [],
    }))
    const documentIds = new Set(docs.map((doc) => doc.id))
    const visibleEditing = Object.fromEntries([...editing].filter(([page]) =>
      documentIds.has(page) || one(`SELECT 1 FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
        WHERE p.id=? AND n.space=? AND EXISTS(SELECT 1 FROM plugin_grants g
          WHERE g.space=? AND g.plugin='notebooks' AND g.command='read' AND g.version=?)`,
      page, s.id, s.id, notebookHost.manifest('notebooks').version)))
    const messages = all(
      `SELECT m.*,n.position,n.candidates,m.text IS NULL removed,p.name,EXISTS(SELECT 1 FROM transfer_messages WHERE message=m.id) AS transferred,(SELECT jobs FROM status_requests WHERE message=m.id) statusIds,EXISTS(SELECT 1 FROM suppressed WHERE job=m.job) AS unavailable FROM messages m JOIN people p ON p.id=m.actor LEFT JOIN narrowing n ON n.message=m.id WHERE m.scope=? AND (
        m.rowid IN (SELECT rowid FROM messages WHERE scope=? ORDER BY rowid DESC LIMIT 100)
        OR (n.message IS NOT NULL AND EXISTS(
          SELECT 1 FROM json_each(n.candidates) c JOIN jobs r ON r.id=json_extract(c.value,'$.id')
          WHERE r.generation=json_extract(c.value,'$.generation') AND r.state IN ('running','queued','waiting')
          AND NOT EXISTS(SELECT 1 FROM suppressed WHERE job=r.id)))
        OR m.job IN (SELECT j.id FROM jobs j WHERE j.scope=? AND j.actor=? AND (j.state IN ('blocked','waiting') OR (j.kind='review' AND j.state IN ('running','queued')))
          AND NOT EXISTS(SELECT 1 FROM suppressed WHERE job=j.id))
      ) ORDER BY m.rowid DESC`,
      s.id,s.id,s.id,actor,
    )
      .reverse()
      .map((m) =>
        m.unavailable || (m.protected && !allowed.includes(m.protected))
          ? { ...m, job: null, protected: null, answer: 'Result no longer available' }
          : m,
      )
    const notes = all('SELECT * FROM notes WHERE scope=? AND body IS NOT NULL', s.id)
    const jobs = all(
      `SELECT j.*,p.name FROM jobs j JOIN people p ON p.id=j.actor WHERE j.scope=? AND NOT EXISTS(SELECT 1 FROM suppressed WHERE job=j.id) AND (
        j.rowid IN (SELECT rowid FROM jobs WHERE scope=? AND NOT EXISTS(SELECT 1 FROM suppressed WHERE job=jobs.id) ORDER BY updated DESC LIMIT 100)
        OR (j.actor=? AND (j.state IN ('blocked','waiting') OR (j.kind='review' AND j.state IN ('running','queued'))))
      ) ORDER BY j.updated DESC`,
      s.id,s.id,actor,
    )
      .filter((j) => allowed.includes(j.source) && (!j.target || allowed.includes(j.target)))
      .map(({ inputs, attempt, selected, ...j }) => ({
        ...j,
        stream: j.state === 'running' && j.kind !== 'review' && attempt
          ? streamedAnswer(attempt) : '',
        reviewScope: j.kind === 'review' && j.scope === actor && inputs
          ? reviewScope(inputs, actor, j.source, j.epoch) : undefined,
        decision: reviewDecision(j, actor),
        ...assessments(j),
        changes: visibleChanges(j),
        queue: queueDetail(j),
        findings: JSON.parse(j.findings),
        usage: JSON.parse(j.usage),
        receipt: JSON.parse(j.receipt),
      }))
    const conflicts =
      !s.archived && s.role !== 'viewer'
        ? all(
            "SELECT e.handle id,j.selected,j.doc,j.base,p.name requester FROM jobs j JOIN shared_edits e ON e.job=j.id JOIN people p ON p.id=j.actor WHERE j.target=? AND j.state='conflict'",
            s.id,
          ).map((j) => ({
            ...j,
            selected: JSON.parse(j.selected),
          }))
        : []
    return {
      ...s,
      codingEnabled: s.id !== actor &&
        one(`SELECT COUNT(*) n FROM plugin_grants WHERE space=? AND plugin='coding'
          AND version=? AND command IN ('list','offer','request')`,
        s.id, codingHost.manifest('coding').version).n === 3,
      recovery: s.id === actor ? null : recoveryFor(s.id, actor),
      connection,
      providerActivity: s.id === actor ? [] : providerActivity(s.id),
      provider: connection.configured ? 'Connected provider' : connection.localAvailable ? 'Local Ollama' : 'Connect a provider',
      transfer: offerFor(s.id, actor),
      viewerReads: s.role === 'viewer' ? viewerReads(actor, s.id) : undefined,
      viewerLimit: s.role === 'owner' && actor !== s.id ? viewerLimit(s.id) : undefined,
      budget:
        (s.role === 'owner' || connection.owner === actor)
          ? {
              ...balance(s.id),
              models: measuredModels(s.id),
              spending: spending(s.id, new Date().toISOString().slice(0, 10)),
            }
          : null,
      members,
      editing: visibleEditing,
      invitations,
      notebookVersion: one("SELECT COALESCE(MAX(id),0) value FROM events WHERE scope=? AND kind LIKE 'plugin:notebooks.%'", s.id).value,
      docs,
      messages: withCorrections(withStatus(messages, jobs, list), jobs),
      notes,
      jobs,
      conflicts,
    }
  })
  const pendingInvites = all(
    'SELECT s.name FROM invitations i JOIN spaces s ON s.id=i.space WHERE i.claimant=? AND i.expires>? AND NOT EXISTS(SELECT 1 FROM members m WHERE m.space=i.space AND m.person=?)',
    actor, Date.now(), actor,
  )
  return { person, sections, pendingInvites }
}
export function invalidate(scope: string, replacement?: { owner: string; before: any; model: string }) {
  run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', scope)
  for (const j of all(
    "SELECT * FROM jobs WHERE (source=? OR target=?) AND state IN ('running','queued','waiting','conflict')",
    scope,
    scope,
  )) {
    // Only a same-host read can continue. Never redirect someone else's
    // private question, refresh an approval, or replay a write.
    if (
      replacement &&
      j.source === scope &&
      j.target !== scope &&
      (j.scope === scope || j.actor === replacement.owner) &&
      j.epoch === replacement.before.epoch &&
      j.model === replacement.before.model &&
      ['queued', 'running'].includes(j.state) &&
      ['answer', 'review'].includes(j.kind) &&
      !j.receipt &&
      !j.selected &&
      !one('SELECT 1 FROM suppressed WHERE job=?', j.id)
    ) {
      run(
        "UPDATE jobs SET state='queued',generation=generation+1,attempt=NULL,model=?,epoch=?,updated=?,detail='Local model changed. Continuing from the last checked step.' WHERE id=?",
        replacement.model,
        j.epoch + (scope === replacement.owner ? 0 : 1),
        Date.now(),
        j.id,
      )
      // Let the old reservation settle. Its generation can no longer publish.
      continue
    }
    run(
      "UPDATE jobs SET state='blocked',generation=generation+1,detail='Permissions or model changed. Review again.' WHERE id=?",
      j.id,
    )
    controllers.get(j.id)?.abort()
  }
}
function change(actor: string, b: any) {
  const scope = word(b.scope)
  const s = access(actor, scope)
  // A revision can still match after a full archive/restore cycle. Older clients
  // without a Space version must refresh before writing to a restored Space.
  if (scope !== actor && b.epoch !== s.epoch) {
    requireThat(
      b.epoch === undefined &&
        !one('SELECT 1 FROM former_members WHERE space=? AND person=?', scope, actor) &&
        !one("SELECT 1 FROM events WHERE scope=? AND kind='archive'", scope),
      'Space changed. Refresh and check the audience before trying again.',
      409,
    )
  }
  if (b.action === 'create') {
    const key = id()
    run('INSERT INTO spaces VALUES(?,?,?,1,NULL,0)', key, word(b.name, 60), word(b.icon || 'book', 15))
    run("INSERT INTO members VALUES(?,?,'owner')", key, actor)
    installNotebookForSpace(key, actor)
    return { id: key }
  }
  if (b.action === 'judge') return judge(actor, b)
  if (b.action === 'ask') return ask(actor, b)
  if (b.action === 'narrow') return narrow(actor, b)
  if (b.action === 'correct') return correctReview(actor, b)
  if (b.action === 'renew') return renewReview(actor, b)
  if (b.action === 'retry') {
    const j = one(
      "SELECT * FROM jobs WHERE id=? AND actor=? AND scope=? AND state='blocked'",
      b.id,
      actor,
      scope,
    )
    requireThat(
      !one('SELECT 1 FROM suppressed WHERE job=?', b.id),
      'That result is no longer available.',
      409,
    )
    requireThat(j && !j.selected, 'Already disclosed. Check the destination first.', 409)
    requireThat(b.generation === undefined || b.generation === j.generation, 'Review changed.', 409)
    requireThat(reviewDecision(j, actor)?.state !== 'expired', 'Start a fresh review.', 409)
    const src = access(actor, j.source)
    requireThat(src.model && !src.archived, 'Connect a model first.', 409)
    if (j.scope !== actor) access(actor, scope, 'editor')
    const target = j.target ? access(actor, j.target, 'editor') : null
    if (target) requireThat(src.role === 'owner')
    requireThat(!j.target || j.targetEpoch === target.epoch, 'Audience changed. Send a new request.', 409)
    run(
      "UPDATE jobs SET generation=generation+1,state='queued',epoch=?,model=?,updated=?,detail='Retry queued',attempt=NULL,findings=NULL WHERE id=?",
      src.epoch,
      src.model,
      Date.now(),
      j.id,
    )
    return {}
  }
  if (b.action === 'stop') {
    stop(actor, b)
    return {}
  }
  if (b.action === 'decline') return decline(actor, b)
  if (b.action === 'share') return share(actor, b)
  if (b.action === 'resolve') return applyPatch(actor, b)
  if (b.action === 'note') {
    access(actor, scope, 'editor')
    const body = word(b.body, 2000)
    if (b.id) {
      requireThat(
        run(
          'UPDATE notes SET actor=?,body=?,version=version+1 WHERE scope=? AND id=? AND body IS NOT NULL AND version=?',
          actor,
          body,
          scope,
          b.id,
          b.version,
        ).changes,
        'Note changed',
        409,
      )
      suppress(b.id)
      invalidate(scope)
    } else {
      const note = id()
      run('INSERT INTO notes VALUES(?,?,?,?,?,1)', note, scope, actor, null, body)
      run('INSERT INTO note_commands VALUES(?,?,?)', actor, b.key, note)
    }
    if (b.id) run('INSERT INTO note_commands VALUES(?,?,?)', actor, b.key, b.id)
    return {}
  }
  if (b.action === 'forget') {
    access(actor, scope, 'editor')
    requireThat(
      one('SELECT 1 FROM notes WHERE id=? AND scope=? AND version=?', b.id, scope, b.version ?? 1),
      'Note changed',
      409,
    )
    requireThat(
      run(
        'UPDATE notes SET body=NULL,version=version+1 WHERE id=? AND scope=? AND body IS NOT NULL',
        b.id,
        scope,
      ).changes,
    )
    suppress(b.id)
    invalidate(scope)
    return {}
  }
  if (b.action === 'tariff' || b.action === 'adjust') {
    if (b.action === 'tariff') approve(actor, scope, b)
    else adjust(actor, scope, b)
    return {}
  }
  if (b.action === 'viewerLimit') {
    setViewerLimit(actor, scope, b.limit)
    return {}
  }
  if (b.action === 'allowance') {
    if (scope !== actor && !binding(scope).configured) access(actor, scope, 'owner')
    requireThat(scope === actor || providerOwner(scope) === actor ||
      (!binding(scope).configured && s.role === 'owner' && binding(scope).localAvailable),
    'Only the connection owner can set its allowance', 403)
    requireThat(Number.isSafeInteger(b.limit) && b.limit >= 0, 'Enter a whole token amount', 400)
    run(
      'INSERT INTO allowances VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET ceiling=excluded.ceiling',
      scope,
      b.limit,
    )
    return {}
  }
  if (b.action === 'dismissModelSetup') {
    requireThat(scope === actor, 'Only your personal model setup can be dismissed', 403)
    run('INSERT OR IGNORE INTO model_onboarding VALUES(?)', actor)
    return {}
  }
  if (b.action === 'model') {
    if (scope !== actor && !binding(scope).configured) access(actor, scope, 'owner')
    requireThat(scope === actor || providerOwner(scope) === actor ||
      (!binding(scope).configured && s.role === 'owner' && binding(scope).localAvailable),
    'Only the connection owner can select its model', 403)
    requireThat(binding(scope).configured || binding(scope).localAvailable, 'Connect a model provider for this Space', 409)
    if (binding(scope).configured)
      requireThat(one('SELECT ceiling FROM allowances WHERE scope=?', scope)?.ceiling !== undefined,
        'Set a daily token limit before selecting this provider.', 409)
    if (s.model === b.model) return {}
    const model = word(b.model, 160)
    if (actor === scope) {
      run('UPDATE people SET model=? WHERE id=?', model, actor)
      run('INSERT OR IGNORE INTO model_onboarding VALUES(?)', actor)
    }
    else run('UPDATE spaces SET model=? WHERE id=?', model, scope)
    invalidate(scope, { owner: actor, before: s, model })
    return {}
  }
  requireThat(scope !== actor)
  if (b.action === 'restore') return restore(actor, b)
  if (b.action === 'save') {
    const key = b.id || id()
    const version = save(actor, scope, key, b.base, b.title, b.body, id())
    return { id: key, version }
  }
  if (b.action === 'withdraw') {
    requireThat(
      run('DELETE FROM offers WHERE id=? AND space=? AND ? IN (owner,recipient)', word(b.id), scope, actor)
        .changes,
      'Offer no longer available',
      409,
    )
    return {}
  }
  if (b.action === 'leave') {
    requireThat(s.role !== 'owner', 'Transfer ownership before leaving', 409)
    run('DELETE FROM members WHERE space=? AND person=?', scope, actor)
    invalidate(scope)
    return {}
  }
  requireThat(s.role === 'owner', 'Owner only', 403)
  if (b.action === 'archive' || b.action === 'unarchive') {
    requireThat(!pendingLoss(scope), 'Resolve the ownership case first', 409)
    const next = b.action === 'archive' ? 1 : 0
    requireThat(
      Number.isSafeInteger(b.epoch) &&
        run('UPDATE spaces SET archived=? WHERE id=? AND epoch=? AND archived<>?', next, scope, b.epoch, next)
          .changes,
      'Space changed. Review its current status before trying again.',
      409,
    )
    run('DELETE FROM invitations WHERE space=?', scope)
    invalidate(scope)
    return {}
  }
  access(actor, scope, 'owner')
  switch (b.action) {
    case 'rename':
      run('INSERT OR IGNORE INTO aliases VALUES(?,?)', scope, s.name)
      run('UPDATE spaces SET name=? WHERE id=?', word(b.name, 60), scope)
      break
    case 'invite': {
      const token = secret()
      run(
        'INSERT INTO invitations VALUES(?,?,?,?,?,?,NULL)',
        id(),
        hash(token),
        scope,
        actor,
        b.role === 'editor' ? 'editor' : 'viewer',
        Date.now() + 86400000,
      )
      return { url: origin + '/#invite=' + token }
    }
    case 'revoke':
      run('DELETE FROM invitations WHERE id=? AND space=?', b.id, scope)
      break
    case 'confirm': {
      const inv = one(
        'SELECT * FROM invitations WHERE id=? AND space=? AND owner=? AND claimant=? AND expires>?',
        b.id,
        scope,
        actor,
        b.person,
        Date.now(),
      )
      requireThat(inv, 'Invitation changed or expired', 409)
      run('INSERT INTO members VALUES(?,?,?)', scope, inv.claimant, inv.role)
      run('UPDATE people SET active=1 WHERE id=?', inv.claimant)
      run('DELETE FROM invitations WHERE id=?', b.id)
      invalidate(scope)
      break
    }
    case 'role': {
      requireThat(b.person !== actor && ['remove', 'editor', 'viewer'].includes(b.role), 'Invalid role', 400)
      if (b.role === 'remove') run('DELETE FROM members WHERE person=? AND space=?', b.person, scope)
      else run('UPDATE members SET role=? WHERE person=? AND space=?', b.role, b.person, scope)
      invalidate(scope)
      break
    }
    default:
      requireThat(false)
  }
  return {}
}
export function command(actor: string, b: any) {
  requireThat(typeof b.key === 'string' && /^[a-f0-9-]{36}$/.test(b.key), 'Missing command ID', 400)
  return db.transaction(() => {
    requireThat(
      !one('SELECT 1 FROM fenced_commands WHERE actor=? AND id=?', actor, b.key),
      'This operation occurred after the restored snapshot. Review before making a new request.',
      409,
    )
    const digest = hash(JSON.stringify(b))
    const old = one('SELECT * FROM commands WHERE actor=? AND id=?', actor, b.key)
    if (old) {
      access(actor, b.scope)
      requireThat(digest === old.hash, 'Command ID reused', 409)
      requireThat(!['invite', 'share', 'resolve'].includes(b.action), 'Already applied. Refresh status.', 409)
      const receipt = JSON.parse(old.result)
      // A personal Space may still exist after its reader grant was revoked.
      // Never acknowledge a hidden result or re-run the original operation.
      if (b.action === 'ask') {
        if (b.reply) reference(actor, b.scope, b.reply)
        if (receipt.job)
          requireThat(
            !one('SELECT 1 FROM suppressed WHERE job=?', receipt.job),
            'That result is no longer available.',
            409,
          )
        checkReader(actor, b)
      }
      return receipt
    }
    const result = change(actor, b)
    run(
      'INSERT INTO commands VALUES(?,?,?,?)',
      actor,
      b.key,
      digest,
      JSON.stringify(b.action === 'invite' ? {} : result),
    )
    event(actor, b.scope, b.action)
    return result
  })()
}

function reviewScope(inputs: string, actor: string, source: string, epoch: number) {
  const { docs, pages, page, limited, reply } = JSON.parse(inputs)
  if (reply) return undefined
  if (!pages && !page) return { docs, limited: !!limited }
  try {
    const selected = pages || [page]
    return { docs: selected.map(({ id, head }: { id: string; head: number }) => {
      const current = notebookInput(actor, source, epoch, { id, head })
      return { id, head, title: current.title }
    }), limited: !!limited, resource: 'page' }
  } catch { return undefined }
}
