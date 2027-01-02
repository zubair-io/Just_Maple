import { access, all, db, event, id, one, requireThat, run, word } from './store'
import { PluginHost, type PluginManifest } from './plugins'
import './agent-devices'

db.exec(`
CREATE TABLE IF NOT EXISTS code_sources(
  id TEXT PRIMARY KEY, person TEXT NOT NULL, space TEXT NOT NULL, epoch INTEGER NOT NULL,
  device TEXT NOT NULL, root TEXT NOT NULL, repository TEXT NOT NULL,
  created INTEGER NOT NULL, revoked INTEGER);
CREATE INDEX IF NOT EXISTS code_sources_for_space ON code_sources(space,revoked);
`)

const manifest: PluginManifest = {
  id: 'coding', version: 1, resources: ['repository'], commands: [
    { name: 'list', resource: 'repository', role: 'viewer', mutates: false },
    { name: 'offer', resource: 'repository', role: 'editor', mutates: true },
  ],
}

function exactRoot(input: unknown) {
  const root = word(input, 1024)
  requireThat(root.startsWith('/') && root !== '/' && !root.endsWith('/') &&
    !root.includes('//') && !/[\x00-\x1f\x7f]/.test(root) &&
    root.split('/').every((part, index) => index === 0 || (part !== '.' && part !== '..')),
  'Choose an exact local repository folder', 400)
  return root
}

function githubRepository(input: unknown) {
  const repository = word(input, 200)
  requireThat(/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repository) &&
    !['.', '..'].includes(repository.split('/')[1]) &&
    !repository.toLowerCase().endsWith('.git'), 'Choose a GitHub repository', 400)
  return repository
}

function offer(actor: string, space: string, epoch: number, input: any) {
  const device = word(input?.device)
  requireThat(one(`SELECT 1 FROM agent_devices WHERE id=? AND person=? AND revoked IS NULL`,
    device, actor), 'Use your registered device', 403)
  const root = exactRoot(input?.root)
  const repository = githubRepository(input?.repository)
  const key = id()
  run('INSERT INTO code_sources VALUES(?,?,?,?,?,?,?,?,NULL)',
    key, actor, space, epoch, device, root, repository, Date.now())
  return { id: key, repository }
}

function visibleSources(space: string, epoch: number) {
  return all(`SELECT c.id,c.repository,c.person owner,d.label device FROM code_sources c
    JOIN agent_devices d ON d.id=c.device AND d.person=c.person AND d.revoked IS NULL
    JOIN people p ON p.id=c.person AND p.active=1
    JOIN members m ON m.space=c.space AND m.person=c.person
    WHERE c.space=? AND c.epoch=? AND c.revoked IS NULL ORDER BY c.created,c.id`, space, epoch)
}

// Registration is called only from a device-authenticated route. The browser
// never supplies a host path, and the device must re-resolve this root and Git
// remote before every later execution. This record grants no shell authority.
export const codingHost = new PluginHost([{ manifest, handlers: {
  list: ({ space, epoch }) => visibleSources(space, epoch),
  offer: ({ actor, space, epoch }, input) => offer(actor, space, epoch, input),
} }])

// The device worker must call this immediately before claiming work and again
// before accepting its receipt. A saved source ID or old operation is not a grant.
export function codeSource(actor: string, source: string) {
  const row = one('SELECT * FROM code_sources WHERE id=? AND person=? AND revoked IS NULL', source, actor)
  requireThat(row, 'Repository authority unavailable', 409)
  requireThat(one('SELECT 1 FROM people WHERE id=? AND active=1', actor),
    'Repository owner unavailable', 409)
  const membership = access(actor, row.space, 'editor')
  requireThat(!membership.archived && membership.epoch === row.epoch,
    'Repository authority changed with the Space', 409)
  requireThat(one(`SELECT 1 FROM agent_devices WHERE id=? AND person=? AND revoked IS NULL`,
    row.device, actor), 'Device unavailable', 409)
  requireThat(one(`SELECT 1 FROM plugin_grants WHERE space=? AND plugin='coding'
    AND version=? AND command='offer'`, row.space, manifest.version),
  'Coding access was revoked', 403)
  return { id: row.id, space: row.space, epoch: row.epoch, device: row.device,
    root: row.root, repository: row.repository }
}

// Revoking authority must work even after the member leaves or the owner turns
// the plugin off. A positive plugin grant is never needed to remove a grant.
export function revokeCodeSource(actor: string, source: string) {
  const row = one('SELECT space FROM code_sources WHERE id=? AND person=?', source, actor)
  requireThat(row, 'Repository authority unavailable', 404)
  run('UPDATE code_sources SET revoked=COALESCE(revoked,?) WHERE id=? AND person=?',
    Date.now(), source, actor)
  if (one('SELECT 1 FROM members WHERE space=? AND person=?', row.space, actor))
    event(actor, row.space, 'coding-source')
  return { revoked: true }
}
