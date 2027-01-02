import { access, all, db, event, id, one, requireThat, run, word } from './store'
import { PluginHost, type PluginManifest } from './plugins'
import './agent-devices'

db.exec(`
CREATE TABLE IF NOT EXISTS code_sources(
  id TEXT PRIMARY KEY, person TEXT NOT NULL, space TEXT NOT NULL, epoch INTEGER NOT NULL,
  device TEXT NOT NULL, root TEXT NOT NULL, repository TEXT NOT NULL,
  created INTEGER NOT NULL, revoked INTEGER);
CREATE INDEX IF NOT EXISTS code_sources_for_space ON code_sources(space,revoked);
CREATE TABLE IF NOT EXISTS code_jobs(
  id TEXT PRIMARY KEY, source TEXT NOT NULL, space TEXT NOT NULL,
  epoch INTEGER NOT NULL, actor TEXT NOT NULL, owner TEXT NOT NULL,
  device TEXT NOT NULL, repository TEXT NOT NULL, brief TEXT NOT NULL,
  state TEXT NOT NULL, generation INTEGER NOT NULL, lease TEXT,
  deadline INTEGER, receipt TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS code_jobs_for_device ON code_jobs(device,state,created);
CREATE INDEX IF NOT EXISTS code_jobs_for_space ON code_jobs(space,created);
CREATE TABLE IF NOT EXISTS code_tools(
  id TEXT PRIMARY KEY, job TEXT NOT NULL, generation INTEGER NOT NULL,
  command TEXT NOT NULL, input TEXT NOT NULL, state TEXT NOT NULL,
  lease TEXT, deadline INTEGER, result TEXT, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS code_tools_for_device ON code_tools(state,created);
CREATE TRIGGER IF NOT EXISTS fence_code_tools AFTER UPDATE OF state,generation ON code_jobs
  WHEN new.state='stopped' OR new.generation<>old.generation BEGIN
  UPDATE code_tools SET state='stopped',lease=NULL
    WHERE job=new.id AND state IN ('queued','claimed');
END;
`)
db.transaction(() => {
  const columns = all('PRAGMA table_info(code_jobs)').map((column) => column.name)
  if (!columns.includes('auto')) db.exec('ALTER TABLE code_jobs ADD COLUMN auto INTEGER NOT NULL DEFAULT 0')
  if (!columns.includes('detail')) db.exec('ALTER TABLE code_jobs ADD COLUMN detail TEXT')
}).immediate()

const manifest: PluginManifest = {
  id: 'coding', version: 2, resources: ['repository'], commands: [
    { name: 'list', resource: 'repository', role: 'viewer', mutates: false },
    { name: 'offer', resource: 'repository', role: 'editor', mutates: true },
    { name: 'request', resource: 'repository', role: 'editor', mutates: true },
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

function requestJob(actor: string, space: string, epoch: number, input: any) {
  const source = word(input?.source)
  const offered = one('SELECT person FROM code_sources WHERE id=? AND space=?', source, space)
  requireThat(offered, 'Repository offer unavailable', 404)
  const authority = codeSource(offered.person, source)
  requireThat(authority.epoch === epoch, 'Repository offer changed', 409)
  const brief = word(input?.brief, 4000)
  const key = id(), stamp = Date.now()
  run(`INSERT INTO code_jobs(id,source,space,epoch,actor,owner,device,repository,brief,
    state,generation,created,updated,auto,detail) VALUES(?,?,?,?,?,?,?,?,?,
    'waiting_permission',1,?,?,1,'Waiting for the repository owner')`,
    key, source, space, epoch, actor, offered.person, authority.device,
    authority.repository, brief, stamp, stamp)
  return { id: key, state: 'waiting_permission', repository: authority.repository }
}

// Registration is called only from a device-authenticated route. The browser
// never supplies a host path, and the device must re-resolve this root and Git
// remote before every later execution. This record grants no shell authority.
export const codingHost = new PluginHost([{ manifest, handlers: {
  list: ({ space, epoch }) => visibleSources(space, epoch),
  offer: ({ actor, space, epoch }, input) => offer(actor, space, epoch, input),
  request: ({ actor, space, epoch }, input) => requestJob(actor, space, epoch, input),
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
  run(`UPDATE code_jobs SET state='stopped',generation=generation+1,lease=NULL,updated=?
    WHERE source=? AND state IN ('waiting_permission','queued','claimed','waiting_device','verifying')`,
  Date.now(), source)
  if (one('SELECT 1 FROM members WHERE space=? AND person=?', row.space, actor))
    event(actor, row.space, 'coding-source')
  return { revoked: true }
}

function currentJob(row: any) {
  const source = codeSource(row.owner, row.source)
  requireThat(source.space === row.space && source.epoch === row.epoch &&
    source.device === row.device && source.repository === row.repository,
  'Coding source changed', 409)
  const member = access(row.actor, row.space, 'editor')
  requireThat(!member.archived && member.epoch === row.epoch,
    'Coding requester changed', 409)
  requireThat(one(`SELECT 1 FROM plugin_grants WHERE space=? AND plugin='coding'
    AND version=? AND command='request'`, row.space, manifest.version),
  'Coding request access was revoked', 403)
  return source
}

function reconcileJob(row: any) {
  if (row.state === 'stopped') return row
  try { currentJob(row) }
  catch {
    run(`UPDATE code_jobs SET state='stopped',generation=generation+1,
      lease=NULL,updated=? WHERE id=?`, Date.now(), row.id)
    event(row.actor, row.space, 'coding-job')
    return { ...row, state: 'stopped', generation: row.generation + 1, lease: null }
  }
  if ((row.state === 'claimed' || row.state === 'queued') &&
      row.deadline <= Date.now()) {
    run(`UPDATE code_jobs SET state='waiting_device',generation=generation+1,
      lease=NULL,updated=? WHERE id=?`, Date.now(), row.id)
    event(row.actor, row.space, 'coding-job')
    return { ...row, state: 'waiting_device', generation: row.generation + 1, lease: null }
  }
  return row
}

export function codeJobAction(actor: string, job: string, action: string) {
  return db.transaction(() => {
    let row = one('SELECT * FROM code_jobs WHERE id=?', job)
    requireThat(row, 'Coding job unavailable', 404)
    requireThat(actor === row.actor || actor === row.owner,
      'Coding job unavailable', 404)
    if (action === 'stop') {
      if (row.state !== 'stopped') {
        run(`UPDATE code_jobs SET state='stopped',generation=generation+1,
          lease=NULL,updated=? WHERE id=?`, Date.now(), job)
        event(actor, row.space, 'coding-job')
      }
      return { state: 'stopped' }
    }
    requireThat(action === 'authorize' && actor === row.owner,
      'Only the source owner may authorize this Mac', 403)
    row = reconcileJob(row)
    requireThat(row.state === 'waiting_permission' || row.state === 'waiting_device',
      'Coding job changed', 409)
    run(`UPDATE code_jobs SET state='queued',generation=generation+1,
      lease=NULL,deadline=?,updated=?,detail='Waiting for the Mac' WHERE id=?`,
    Date.now() + 10 * 60_000, Date.now(), job)
    event(actor, row.space, 'coding-job')
    return { state: 'queued' }
  }).immediate()
}

export function codeJobs(actor: string, space: string) {
  access(actor, space)
  return db.transaction(() => {
    const publications = !!one(`SELECT 1 FROM sqlite_master WHERE type='table'
      AND name='code_publications'`)
    for (const row of all('SELECT * FROM code_jobs WHERE space=? ORDER BY created DESC LIMIT 100', space))
      reconcileJob(row)
    return all(`SELECT j.id,j.source,j.repository,j.brief,j.actor,j.owner,j.state,j.detail,j.auto,j.generation,
      j.created,j.updated,CASE WHEN d.last_seen>? THEN 1 ELSE 0 END device_online
      FROM code_jobs j JOIN agent_devices d ON d.id=j.device
      WHERE j.space=? ORDER BY j.created DESC LIMIT 100`, Date.now() - 45000, space)
      .map((row: any) => {
        const proof = ['verifying','blocked','ready_for_review'].includes(row.state)
          ? currentEvidence(row.id, row.generation)
          : { verification: { state: 'pending' }, tests: { state: 'pending' } }
        const publication = publications
          ? one('SELECT state,review,receipt FROM code_publications WHERE job=?', row.id) : null
        return { ...row,
          state: row.state === 'queued' && !row.device_online ? 'waiting_device' : row.state,
          verification: proof.verification.state, tests: proof.tests.state,
          publication: publication?.state ?? null,
          review: publication?.review ? JSON.parse(publication.review) : null,
          publicationUrl: publication?.state === 'published' && publication.receipt
            ? JSON.parse(publication.receipt).url : null,
          publicationDetail: publication?.state === 'blocked' && publication.receipt
            ? JSON.parse(publication.receipt).detail : null }
      })
  }).immediate()
}

// Device authentication is done by the route before these functions are called.
// A lease is valid only for one generation and one active source authority.
export function claimCodeJob(owner: string, device: string) {
  return db.transaction(() => {
    for (const row of all(`SELECT * FROM code_jobs WHERE owner=? AND device=? AND state='queued'
      ORDER BY created LIMIT 10`, owner, device)) {
      if (reconcileJob(row).state !== 'queued') continue
      const lease = id()
      run(`UPDATE code_jobs SET state='claimed',lease=?,updated=?
        WHERE id=? AND generation=? AND state='queued'`, lease, Date.now(), row.id, row.generation)
      event(row.actor, row.space, 'coding-job')
      return { id: row.id, generation: row.generation, lease,
        source: row.source, root: codeSource(owner, row.source).root,
        repository: row.repository, brief: row.brief, deadline: row.deadline }
    }
    return null
  }).immediate()
}

export function activeCodeJob(owner: string, device: string, input: any) {
  const row = one('SELECT * FROM code_jobs WHERE id=? AND owner=? AND device=?',
    word(input?.id), owner, device)
  if (!row || row.state !== 'claimed' || row.generation !== input.generation ||
      row.lease !== input.lease || row.deadline <= Date.now()) return { active: false }
  try { currentJob(row) }
  catch { return { active: false } }
  return { active: true }
}

export function codeJobReceipt(owner: string, device: string, input: any) {
  return db.transaction(() => {
    const row = one('SELECT * FROM code_jobs WHERE id=? AND owner=? AND device=?',
      word(input?.id), owner, device)
    requireThat(row && row.generation === input.generation && row.lease === input.lease,
    'Coding lease changed', 409)
    currentJob(row)
    requireThat(input?.outcome === 'prepared' || input?.outcome === 'blocked',
      'Invalid coding receipt', 400)
    const detail = word(input?.detail, 4000)
    const receipt = JSON.stringify({ outcome: input.outcome, detail })
    if (row.state === 'verifying' || row.state === 'waiting_device') {
      requireThat(row.receipt === receipt, 'Coding receipt changed', 409)
      return { accepted: true, state: row.state }
    }
    requireThat(row.state === 'claimed' && row.deadline > Date.now(),
      'Coding lease expired', 409)
    run(`UPDATE code_jobs SET state=?,receipt=?,updated=?,detail=? WHERE id=?
      AND generation=? AND state='claimed'`,
      input.outcome === 'prepared' ? 'verifying' : 'waiting_device',
      receipt, Date.now(), input.outcome === 'prepared' ?
        'Preparing the coding agent' : 'Mac preparation blocked', row.id, row.generation)
    event(row.actor, row.space, 'coding-job')
    return { accepted: true, state: input.outcome === 'prepared' ? 'verifying' : 'waiting_device' }
  }).immediate()
}

function safeCodingPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= 200 &&
    !path.startsWith('/') && !path.includes('\\') &&
    !/[\x00-\x1f\x7f]/.test(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' &&
      part.toLowerCase() !== '.git' && part.toLowerCase() !== '.ssh' &&
      !part.toLowerCase().startsWith('.env') && !/\.(pem|key)$/i.test(part))
}

function toolInput(command: string, input: any) {
  requireThat(['list', 'search', 'read', 'replace', 'create', 'verify', 'test'].includes(command), 'Unknown coding tool', 400)
  if (command === 'verify' || command === 'test') {
    requireThat(input && typeof input === 'object' && !Array.isArray(input) &&
      Object.keys(input).length === 0, 'This check has no model-supplied command', 400)
    return '{}'
  }
  if (command === 'list') {
    requireThat(input && typeof input === 'object' && !Array.isArray(input) &&
      Object.keys(input).every((key) => key === 'path' || key === 'after') &&
      (input.path === undefined || input.path === '' || safeCodingPath(input.path)) &&
      (input.after === undefined || input.after === '' ||
        (safeCodingPath(input.after) && !input.after.includes('/'))),
    'Choose a directory within the worktree', 400)
    return JSON.stringify({ path: input.path || '', after: input.after || '' })
  }
  if (command === 'search') {
    requireThat(input && typeof input === 'object' && !Array.isArray(input) &&
      Object.keys(input).length === 1 && typeof input.query === 'string' &&
      input.query.length > 0 && input.query.length <= 80 &&
      !/[\x00-\x1f\x7f]/.test(input.query), 'Choose a short literal search term', 400)
    return JSON.stringify({ query: input.query })
  }
  const path = input?.path
  requireThat(safeCodingPath(path),
  'Choose a file within the worktree', 400)
  if (command === 'read') return JSON.stringify({ path })
  if (command === 'create') {
    requireThat(typeof input?.text === 'string' &&
      Buffer.byteLength(input.text) <= 16_384,
    'New file is too large', 413)
    return JSON.stringify({ path, text: input.text })
  }
  const old = input?.old
  requireThat(typeof old === 'string' && old.length > 0 &&
    Buffer.byteLength(old) <= 16_384, 'Original text is too large', 413)
  requireThat(typeof input?.replacement === 'string' &&
    Buffer.byteLength(input.replacement) <= 16_384,
  'Replacement text is too large', 413)
  return JSON.stringify({ path, old, replacement: input.replacement })
}

function checkedVerification(detail: string, prepared: string | null) {
  try {
    const base = JSON.parse(prepared ?? '{}').detail?.match(/\bHEAD ([0-9a-f]{40})\b/)?.[1]
    const proof = JSON.parse(detail)
    requireThat(base && proof.base === base && proof.check === 'passed' &&
      /^[0-9a-f]{64}$/.test(proof.diff_sha256) &&
      Array.isArray(proof.files) && proof.files.length > 0 && proof.files.length <= 100 &&
      proof.files.every(safeCodingPath) &&
      new Set(proof.files).size === proof.files.length &&
      typeof proof.excerpt === 'string' && Buffer.byteLength(proof.excerpt) <= 12_000,
    'Incomplete or stale verification evidence', 400)
    return JSON.stringify({ outcome: 'success', detail: JSON.stringify(proof) })
  } catch {
    return JSON.stringify({ outcome: 'blocked',
      detail: 'Incomplete or stale verification evidence' })
  }
}

function checkedTests(detail: string, prepared: string | null) {
  try {
    const base = JSON.parse(prepared ?? '{}').detail?.match(/\bHEAD ([0-9a-f]{40})\b/)?.[1]
    const proof = JSON.parse(detail)
    requireThat(base && proof.base === base &&
      typeof proof.runner === 'string' &&
      /^bun test(?: [A-Za-z0-9_./-]+)*$/.test(proof.runner) &&
      !proof.runner.split(' ').slice(2).some((part: string) =>
        part.startsWith('/') || part.startsWith('-') || part.includes('..')) &&
      proof.check === 'passed' && proof.exit === 0 &&
      /^[0-9a-f]{64}$/.test(proof.diff_sha256) &&
      typeof proof.output === 'string' && Buffer.byteLength(proof.output) <= 8192,
    'Incomplete or stale test evidence', 400)
    return JSON.stringify({ outcome: 'success', detail: JSON.stringify(proof) })
  } catch {
    return JSON.stringify({ outcome: 'blocked', detail: 'Incomplete or stale test evidence' })
  }
}

function checkedListing(detail: string, input: string) {
  try {
    const requested = JSON.parse(input)
    const proof = JSON.parse(detail)
    requireThat(proof.path === requested.path && proof.after === requested.after &&
      Array.isArray(proof.entries) &&
      proof.entries.length <= 50 && typeof proof.truncated === 'boolean' &&
      proof.entries.every((entry: any) => entry &&
        typeof entry.name === 'string' && entry.name.length > 0 &&
        !entry.name.includes('/') &&
        Buffer.compare(Buffer.from(entry.name), Buffer.from(proof.after)) > 0 &&
        safeCodingPath([requested.path, entry.name].filter(Boolean).join('/')) &&
        (entry.kind === 'file' || entry.kind === 'directory')) &&
      new Set(proof.entries.map((entry: any) => entry.name)).size === proof.entries.length &&
      proof.entries.every((entry: any, index: number) =>
        index === 0 || Buffer.compare(Buffer.from(proof.entries[index - 1].name),
          Buffer.from(entry.name)) < 0) &&
      Buffer.byteLength(detail) <= 8192,
    'Invalid file listing', 400)
    return JSON.stringify({ outcome: 'success', detail: JSON.stringify(proof) })
  } catch {
    return JSON.stringify({ outcome: 'blocked', detail: 'Invalid file listing' })
  }
}

function checkedSearch(detail: string, input: string) {
  try {
    const proof = JSON.parse(detail)
    requireThat(proof.query === JSON.parse(input).query &&
      Array.isArray(proof.paths) && proof.paths.length <= 30 &&
      proof.paths.every(safeCodingPath) &&
      new Set(proof.paths).size === proof.paths.length &&
      typeof proof.truncated === 'boolean' && Buffer.byteLength(detail) <= 8192,
    'Invalid file search', 400)
    return JSON.stringify({ outcome: 'success', detail: JSON.stringify(proof) })
  } catch {
    return JSON.stringify({ outcome: 'blocked', detail: 'Invalid file search' })
  }
}

function latestVerification(job: string, generation: number) {
  const latest = one(`SELECT command,state,result FROM code_tools
    WHERE job=? AND generation=? AND command IN ('replace','create','verify')
    ORDER BY rowid DESC LIMIT 1`, job, generation)
  if (!latest || latest.command !== 'verify') return { state: 'pending' }
  return { state: latest.state,
    evidence: latest.state === 'completed' ? JSON.parse(JSON.parse(latest.result).detail) : null }
}

function latestTests(job: string, generation: number) {
  const latest = one(`SELECT command,state,result FROM code_tools
    WHERE job=? AND generation=? AND command IN ('replace','create','test')
    ORDER BY rowid DESC LIMIT 1`, job, generation)
  if (!latest || latest.command !== 'test') return { state: 'pending' }
  return { state: latest.state,
    evidence: latest.state === 'completed' ? JSON.parse(JSON.parse(latest.result).detail) : null }
}

function currentEvidence(job: string, generation: number) {
  const verification = latestVerification(job, generation)
  const tests = latestTests(job, generation)
  return { verification,
    tests: verification.state === 'completed' && tests.state === 'completed' &&
      verification.evidence.diff_sha256 !== tests.evidence.diff_sha256
      ? { state: 'stale' } : tests }
}

export function codeJobEvidence(actor: string, space: string, job: string) {
  const row = one('SELECT * FROM code_jobs WHERE id=?', job)
  requireThat(row && row.space === space && (actor === row.actor || actor === row.owner),
    'Coding job unavailable', 404)
  currentJob(row)
  return { job: row.id, generation: row.generation,
    ...currentEvidence(row.id, row.generation) }
}

export function codeToolStatus(actor: string, space: string, job: string, operation: string) {
  const parent = one('SELECT * FROM code_jobs WHERE id=? AND space=?', job, space)
  requireThat(parent && (actor === parent.actor || actor === parent.owner),
    'Coding job unavailable', 404)
  currentJob(parent)
  const tool = one('SELECT * FROM code_tools WHERE id=? AND job=? AND generation=?',
    operation, job, parent.generation)
  requireThat(tool, 'Coding operation unavailable', 404)
  return { id: tool.id, command: tool.command, state: tool.state,
    result: ['completed', 'blocked'].includes(tool.state) ? JSON.parse(tool.result) : null }
}

// A coordinator will call this after a prepared worktree. Saving the operation
// before dispatch gives retries one exact action and one durable receipt.
export function queueCodeTool(actor: string, job: string, operation: string,
                              command: string, input: any) {
  return db.transaction(() => {
    const row = one('SELECT * FROM code_jobs WHERE id=?', job)
    requireThat(row && row.actor === actor && row.state === 'verifying',
      'Coding job is not ready for a tool', 409)
    currentJob(row)
    const payload = toolInput(command, input)
    const key = word(operation, 100)
    const prior = one('SELECT * FROM code_tools WHERE id=?', key)
    if (prior) {
      requireThat(prior.job === job && prior.generation === row.generation &&
        prior.command === command && prior.input === payload,
      'Coding operation changed', 409)
      return { id: key, state: prior.state }
    }
    requireThat(!one("SELECT 1 FROM code_tools WHERE job=? AND state IN ('queued','claimed')",
      job), 'Finish the current coding tool first', 409)
    requireThat(one('SELECT COUNT(*) n FROM code_tools WHERE job=?', job).n < 200,
      'Coding tool budget reached', 409)
    run(`INSERT INTO code_tools VALUES(?,?,?, ?,?,'queued',NULL,?,NULL,?)`,
      key, job, row.generation, command, payload, Date.now() + 120_000, Date.now())
    event(actor, row.space, 'coding-tool')
    return { id: key, state: 'queued' }
  }).immediate()
}

function toolAuthority(row: any, owner: string, device: string) {
  const job = one('SELECT * FROM code_jobs WHERE id=?', row.job)
  requireThat(job && job.owner === owner && job.device === device &&
    job.generation === row.generation && job.state === 'verifying',
  'Coding job changed', 409)
  const source = currentJob(job)
  return { job, source }
}

export function claimCodeTool(owner: string, device: string) {
  return db.transaction(() => {
    for (const row of all(`SELECT t.* FROM code_tools t JOIN code_jobs j ON j.id=t.job
      WHERE j.owner=? AND j.device=? AND t.state='queued' ORDER BY t.created LIMIT 10`,
    owner, device)) {
      try {
        requireThat(row.deadline > Date.now(), 'Coding tool expired', 409)
        const { job, source } = toolAuthority(row, owner, device)
        const lease = id()
        run("UPDATE code_tools SET state='claimed',lease=? WHERE id=? AND state='queued'",
          lease, row.id)
        return { id: row.id, job: job.id, generation: row.generation, lease,
          command: row.command, input: JSON.parse(row.input), root: source.root,
          repository: source.repository, deadline: row.deadline }
      } catch {
        run("UPDATE code_tools SET state='stopped',lease=NULL WHERE id=? AND state='queued'",
          row.id)
      }
    }
    return null
  }).immediate()
}

export function activeCodeTool(owner: string, device: string, input: any) {
  const row = one('SELECT * FROM code_tools WHERE id=?', word(input?.id))
  if (!row || row.state !== 'claimed' || row.generation !== input.generation ||
      row.lease !== input.lease || row.deadline <= Date.now()) return { active: false }
  try { toolAuthority(row, owner, device) }
  catch { return { active: false } }
  return { active: true }
}

export function codeToolReceipt(owner: string, device: string, input: any) {
  return db.transaction(() => {
    const row = one('SELECT * FROM code_tools WHERE id=?', word(input?.id))
    requireThat(row && row.generation === input.generation && row.lease === input.lease,
      'Coding tool lease changed', 409)
    const { job } = toolAuthority(row, owner, device)
    requireThat(input?.outcome === 'success' || input?.outcome === 'blocked',
      'Invalid coding tool receipt', 400)
    requireThat(typeof input?.detail === 'string' &&
      Buffer.byteLength(input.detail) <= 20_000, 'Coding tool receipt too large', 413)
    const result = input.outcome === 'success' && row.command === 'verify'
      ? checkedVerification(input.detail, job.receipt)
      : input.outcome === 'success' && row.command === 'test'
        ? checkedTests(input.detail, job.receipt)
        : input.outcome === 'success' && row.command === 'list'
          ? checkedListing(input.detail, row.input)
        : input.outcome === 'success' && row.command === 'search'
          ? checkedSearch(input.detail, row.input)
        : JSON.stringify({ outcome: input.outcome, detail: input.detail })
    if (row.state === 'completed' || row.state === 'blocked') {
      requireThat(row.result === result, 'Coding tool receipt changed', 409)
      return { accepted: true, state: row.state }
    }
    requireThat(row.state === 'claimed' && row.deadline > Date.now(),
      'Coding tool expired', 409)
    const state = JSON.parse(result).outcome === 'success' ? 'completed' : 'blocked'
    run('UPDATE code_tools SET state=?,result=? WHERE id=? AND state=\'claimed\'',
      state, result, row.id)
    event(job.actor, job.space, 'coding-tool')
    return { accepted: true, state }
  }).immediate()
}
