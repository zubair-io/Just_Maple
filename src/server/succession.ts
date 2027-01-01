import { access, db, event, id, one, requireThat, run, word } from './store'

db.exec(`
CREATE TABLE IF NOT EXISTS successors(space TEXT PRIMARY KEY,owner TEXT,editor TEXT,proposal TEXT UNIQUE,accepted INTEGER);
CREATE TABLE IF NOT EXISTS loss_cases(id TEXT PRIMARY KEY,space TEXT,owner TEXT,editor TEXT,
 reason TEXT,epoch INTEGER,opened INTEGER,ready INTEGER,expires INTEGER,status TEXT,closed INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS pending_loss ON loss_cases(space) WHERE status='open';
CREATE TRIGGER IF NOT EXISTS cancel_successor_delete AFTER DELETE ON members BEGIN
 DELETE FROM successors WHERE space=old.space AND old.person IN(owner,editor);
END;
CREATE TRIGGER IF NOT EXISTS cancel_successor_role AFTER UPDATE OF role ON members WHEN old.role<>new.role BEGIN
 DELETE FROM successors WHERE space=old.space AND old.person IN(owner,editor);
END;
CREATE TRIGGER IF NOT EXISTS cancel_successor_key AFTER DELETE ON credentials BEGIN
 DELETE FROM successors WHERE owner=old.person AND (SELECT count(*) FROM credentials WHERE person=old.person)<2;
END;
CREATE TRIGGER IF NOT EXISTS close_successor_case AFTER DELETE ON successors BEGIN
 UPDATE loss_cases SET editor=NULL WHERE space=old.space AND status='open';
END;
`)
type Intent = { actor: string; space: string; recipient: string; epoch: number; recovery?: string }
type Invalidate = (scope: string) => void
const day = 86400000
const plan = (scope: string) =>
  one(
    `SELECT p.* FROM successors p
 JOIN members o ON o.space=p.space AND o.person=p.owner AND o.role='owner'
 JOIN members e ON e.space=p.space AND e.person=p.editor AND e.role='editor'
 WHERE p.space=?`,
    scope,
  )
export const pendingLoss = (scope: string) =>
  one("SELECT * FROM loss_cases WHERE space=? AND status='open'", scope)
export function recoveryFor(scope: string, actor: string) {
  const c = pendingLoss(scope)
  const p = plan(scope)
  if (!c) return p ? { editor: p.editor, proposal: p.proposal, accepted: !!p.accepted } : null
  const eligible =
    c.expires > Date.now() &&
    c.editor &&
    c.editor === p?.editor &&
    c.epoch === one('SELECT epoch FROM spaces WHERE id=?', scope).epoch
  return {
    id: c.id,
    editor: eligible ? c.editor : null,
    reason: c.reason,
    ready: c.ready,
    expires: c.expires,
    canClaim: !!eligible && actor === c.editor && c.ready <= Date.now() && Date.now() < c.expires,
  }
}

// Called only under the offline process lease. The operator cannot supply the successor.
export function declareLoss(scope: string, reason: string, invalidate: Invalidate) {
  return db
    .transaction(() => {
      const owner = one("SELECT person FROM members WHERE space=? AND role='owner'", scope)?.person
      requireThat(owner && !pendingLoss(scope), 'Choose a Space without a pending case', 409)
      const p = plan(scope)
      const opened = Date.now(),
        caseId = id()
      run('UPDATE spaces SET archived=1,model=NULL WHERE id=?', scope)
      run('DELETE FROM invitations WHERE space=?', scope)
      invalidate(scope)
      run(
        "INSERT INTO loss_cases VALUES(?,?,?,?,?,?,?,?,?,'open',NULL)",
        caseId,
        scope,
        owner,
        p?.accepted ? p.editor : null,
        word(reason, 240),
        access(owner, scope).epoch,
        opened,
        opened + 3 * day,
        opened + 4 * day,
      )
      event('operator', scope, 'archive')
      event('operator', scope, 'owner-loss')
      return caseId
    })
    .immediate()
}
export function checkRecovery(t: Intent) {
  const s = access(t.actor, t.space)
  requireThat(t.actor !== t.space && s.epoch === t.epoch, 'Space changed', 409)
  const pending = pendingLoss(t.space)
  if (pending && t.recovery === 'veto:' + pending.id) {
    requireThat(s.role === 'owner' && t.actor === pending.owner, 'Owner only', 403)
    return
  }
  const p = plan(t.space)
  if (p && !pending) {
    if (t.recovery === 'remove:' + p.proposal) {
      requireThat(t.actor === p.owner || t.actor === p.editor, 'Not your nomination', 403)
      return
    }
    if (t.recovery === 'consent:' + p.proposal) {
      requireThat(!p.accepted && !s.archived && t.actor === p.editor, 'Select the proposed Editor', 403)
      return
    }
  }
  if (t.recovery === 'nominate') {
    requireThat(
      !s.archived &&
        s.role === 'owner' &&
        t.recipient !== t.space &&
        access(t.recipient, t.space).role === 'editor',
      'Select a current Editor',
      403,
    )
    requireThat(
      one('SELECT count(*) n FROM credentials WHERE person=?', t.actor).n >= 2,
      'Add a second passkey first',
      409,
    )
    requireThat(!plan(t.space) && !pendingLoss(t.space), 'Remove the previous successor first', 409)
    return
  }
  const c = pendingLoss(t.space)
  requireThat(
    c &&
      s.archived &&
      c.id === t.recovery &&
      c.editor === t.actor &&
      t.recipient === t.actor &&
      c.epoch === s.epoch &&
      c.ready <= Date.now() &&
      c.expires > Date.now() &&
      p?.accepted &&
      p.editor === t.actor &&
      p.owner === c.owner,
    'Recovery unavailable or expired',
    409,
  )
  return c
}

// Run in the same immediate transaction as verification and credential counter update.
export function applyRecovery(t: Intent, invalidate: Invalidate) {
  const c = checkRecovery(t)
  if (!c) {
    if (t.recovery === 'nominate') {
      run('INSERT INTO successors VALUES(?,?,?,?,0)', t.space, t.actor, t.recipient, id())
      event(t.actor, t.space, 'successor-proposed')
    } else if (t.recovery?.startsWith('consent:')) {
      run('UPDATE successors SET accepted=1 WHERE space=?', t.space)
      event(t.actor, t.space, 'successor-designated')
    } else {
      if (t.recovery?.startsWith('veto:')) {
        run(
          "UPDATE loss_cases SET status='veto',closed=? WHERE space=? AND status='open'",
          Date.now(),
          t.space,
        )
        invalidate(t.space)
      }
      run('DELETE FROM successors WHERE space=?', t.space)
      event(t.actor, t.space, t.recovery?.startsWith('veto:') ? 'recovery-vetoed' : 'successor-removed')
    }
    return
  }
  const now = Date.now()
  run("UPDATE loss_cases SET status='completed',closed=? WHERE id=?", now, c.id)
  run('INSERT INTO transfers VALUES(?,?,?,?,?,?)', c.id, t.space, t.epoch, c.owner, t.actor, now)
  run('DELETE FROM members WHERE space=? AND person=?', t.space, c.owner)
  run("UPDATE members SET role='owner' WHERE person=? AND space=?", t.actor, t.space)
  run('UPDATE spaces SET archived=0,model=NULL WHERE id=?', t.space)
  invalidate(t.space)
  event(t.actor, t.space, 'ownership-recovered')
}
