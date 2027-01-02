import { access, all, db, hash, id, one, requireThat, run, word } from './store'
import { assertPageImages } from './notebook-assets'
import { transferProof } from './transfer-proof'

export interface PageTree {
  schema: 1
  doc: { type: 'doc'; content: unknown[] }
  ink?: { origin: 'editor'; strokes: unknown[]; deleted?: string[] }
}

db.exec(`
CREATE TABLE IF NOT EXISTS notebooks(
  id TEXT PRIMARY KEY, space TEXT NOT NULL, title TEXT NOT NULL, created_by TEXT NOT NULL,
  FOREIGN KEY(space) REFERENCES spaces(id));
CREATE INDEX IF NOT EXISTS notebooks_in_space ON notebooks(space);
CREATE TABLE IF NOT EXISTS notebook_pages(
  id TEXT PRIMARY KEY, notebook TEXT NOT NULL, parent TEXT, position INTEGER NOT NULL,
  title TEXT NOT NULL, head INTEGER NOT NULL DEFAULT 0, source_document TEXT,
  FOREIGN KEY(notebook) REFERENCES notebooks(id));
CREATE TABLE IF NOT EXISTS notebook_revisions(
  page TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL, tree TEXT, actor TEXT NOT NULL,
  at INTEGER NOT NULL, PRIMARY KEY(page,version),
  FOREIGN KEY(page) REFERENCES notebook_pages(id));
CREATE VIRTUAL TABLE IF NOT EXISTS notebook_fts USING fts5(page UNINDEXED, version UNINDEXED, text);
CREATE TABLE IF NOT EXISTS notebook_operations(
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, space TEXT NOT NULL, kind TEXT NOT NULL,
  digest TEXT NOT NULL, result TEXT NOT NULL);
`)
if (!one("SELECT 1 FROM pragma_table_info('notebook_pages') WHERE name='source_document'"))
  db.exec('ALTER TABLE notebook_pages ADD COLUMN source_document TEXT')
if (one("SELECT \"notnull\" FROM pragma_table_info('notebook_revisions') WHERE name='tree'")?.notnull)
  db.transaction(() => {
    db.exec(`CREATE TABLE notebook_revisions_next(
      page TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL, tree TEXT, actor TEXT NOT NULL,
      at INTEGER NOT NULL, PRIMARY KEY(page,version),
      FOREIGN KEY(page) REFERENCES notebook_pages(id))`)
    db.exec('INSERT INTO notebook_revisions_next SELECT * FROM notebook_revisions')
    db.exec('DROP TABLE notebook_revisions')
    db.exec('ALTER TABLE notebook_revisions_next RENAME TO notebook_revisions')
  }).immediate()

function checkGrant(actor: string, space: string, epoch: number, level: 'viewer' | 'editor') {
  requireThat(actor !== space, 'Select a shared Space', 400)
  const grant = access(actor, space, level)
  requireThat(Number.isSafeInteger(epoch) && grant.epoch === epoch, 'Space changed. Refresh before editing.', 409)
}

function once<T>(actor: string, space: string, kind: string, operation: string, input: unknown, act: () => T): T {
  const key = word(operation, 100)
  const digest = hash(JSON.stringify(input))
  return db.transaction(() => {
    const prior = one('SELECT * FROM notebook_operations WHERE id=?', key)
    if (prior) {
      requireThat(prior.actor === actor && prior.space === space && prior.kind === kind && prior.digest === digest,
        'Operation ID belongs to another edit', 409)
      return JSON.parse(prior.result) as T
    }
    const result = act()
    run('INSERT INTO notebook_operations VALUES(?,?,?,?,?,?)', key, actor, space, kind, digest, JSON.stringify(result))
    return result
  }).immediate()
}

function parseTree(input: unknown): PageTree {
  const json = JSON.stringify(input)
  requireThat(json && json.length <= 2_097_152, 'Page is too large', 413)
  const tree = input as PageTree
  requireThat(tree && typeof tree === 'object' && tree.schema === 1 &&
    tree.doc?.type === 'doc' && Array.isArray(tree.doc.content), 'Invalid page tree', 400)
  let count = 0
  function visit(node: unknown, depth: number) {
    requireThat(depth <= 64 && ++count <= 50_000, 'Page is too complex', 413)
    requireThat(node && typeof node === 'object' && !Array.isArray(node), 'Invalid page node', 400)
    const n = node as Record<string, unknown>
    requireThat(typeof n.type === 'string' && /^[a-z][a-z0-9_-]*$/i.test(n.type) &&
      !['html', 'script', 'iframe', 'style'].includes(n.type), 'Unsupported page node', 400)
    if (n.text !== undefined) requireThat(n.type === 'text' && typeof n.text === 'string', 'Invalid page text', 400)
    if (n.attrs !== undefined) {
      requireThat(n.attrs && typeof n.attrs === 'object' && !Array.isArray(n.attrs), 'Invalid page attributes', 400)
      for (const [key, value] of Object.entries(n.attrs as object)) {
        requireThat(!/^on[a-z]/i.test(key) && key !== 'innerHTML', 'Unsafe page attribute', 400)
        if (key === 'href' && typeof value === 'string')
          requireThat(/^(https?:\/\/|mailto:|\/[^/])/.test(value), 'Unsafe link', 400)
      }
    }
    if (n.type === 'inkMark') {
      const attrs = n.attrs as Record<string, unknown> | undefined
      requireThat(attrs && Object.keys(attrs).length === 2 &&
        ['circle', 'strike', 'underline', 'highlight'].includes(String(attrs.shape)) &&
        typeof attrs.color === 'string' &&
        (/^#[0-9a-f]{3,8}$/i.test(attrs.color) || /^[a-z]{3,20}$/i.test(attrs.color)),
      'Invalid ink mark', 400)
    }
    if (n.type === 'image') {
      const attrs = n.attrs as Record<string, unknown> | undefined
      requireThat(attrs && Object.keys(attrs).length === 2 &&
        typeof attrs.asset === 'string' && /^[a-f0-9-]{36}$/.test(attrs.asset) &&
        typeof attrs.alt === 'string' && attrs.alt.length <= 300 &&
        n.content === undefined && n.text === undefined && n.marks === undefined,
      'Invalid page image', 400)
    }
    if (n.marks !== undefined) {
      requireThat(Array.isArray(n.marks), 'Invalid page marks', 400)
      for (const mark of n.marks) visit(mark, depth + 1)
    }
    if (n.content !== undefined) {
      requireThat(Array.isArray(n.content), 'Invalid page children', 400)
      for (const child of n.content) visit(child, depth + 1)
    }
  }
  for (const node of tree.doc.content) visit(node, 1)
  if (tree.ink !== undefined) checkInk(tree.ink)
  return tree
}

function checkInk(ink: PageTree['ink']) {
  requireThat(ink && typeof ink === 'object' && ink.origin === 'editor' &&
    Array.isArray(ink.strokes) && ink.strokes.length <= 10_000,
  'Invalid page ink', 400)
  const ids = new Set<string>()
  for (const stroke of ink.strokes) {
    requireThat(stroke && typeof stroke === 'object' && !Array.isArray(stroke), 'Invalid ink stroke', 400)
    const value = stroke as Record<string, any>
    requireThat(typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 64 &&
      !ids.has(value.id) && typeof value.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(value.color) &&
      typeof value.width === 'number' && Number.isFinite(value.width) && value.width > 0 && value.width <= 100 &&
      Array.isArray(value.points) && value.points.length > 0 && value.points.length <= 10_000,
    'Invalid ink stroke', 400)
    ids.add(value.id)
    requireThat(value.points.every((point: unknown) => Array.isArray(point) &&
      (point.length === 2 || point.length === 3) && point.every((n: unknown) =>
        typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1_000_000) &&
      (point.length === 2 || (point[2] >= 0 && point[2] <= 1))),
    'Invalid ink points', 400)
    if (value.box !== undefined)
      requireThat(value.box && ['x', 'y', 'w', 'h'].every((key) =>
        typeof value.box[key] === 'number' && Number.isFinite(value.box[key]) &&
        Math.abs(value.box[key]) <= 1_000_000) && value.box.w >= 0 && value.box.h >= 0,
      'Invalid ink box', 400)
  }
  requireThat(ink.deleted === undefined || (Array.isArray(ink.deleted) &&
    ink.deleted.length <= 10_000 && ink.deleted.every((key) =>
      typeof key === 'string' && key.length > 0 && key.length <= 64)),
  'Invalid ink tombstones', 400)
}

export function createNotebook(actor: string, space: string, epoch: number, title: string, operation: string) {
  checkGrant(actor, space, epoch, 'editor')
  const name = word(title, 200)
  return once(actor, space, 'create', operation, { epoch, name }, () => {
    const notebook = id()
    run('INSERT INTO notebooks VALUES(?,?,?,?)', notebook, space, name, actor)
    return { id: notebook, title: name }
  })
}

export function savePage(actor: string, space: string, epoch: number, notebook: string,
  page: string | null, base: number, title: string, input: unknown, operation: string) {
  checkGrant(actor, space, epoch, 'editor')
  const name = word(title, 200)
  const tree = parseTree(input)
  requireThat(Number.isSafeInteger(base) && base >= 0, 'Invalid page revision', 400)
  return once(actor, space, 'save', operation, { epoch, notebook, page, base, name, tree }, () => {
    requireThat(one('SELECT 1 FROM notebooks WHERE id=? AND space=?', notebook, space))
    const current = page ? one('SELECT * FROM notebook_pages WHERE id=? AND notebook=?', page, notebook) : null
    requireThat(!current?.source_document, 'Imported document is read-only during migration.', 409)
    requireThat((current?.head ?? 0) === base && (!page || current),
      'Page changed. Compare the current revision before saving.', 409)
    if (current) requireThat(one('SELECT tree FROM notebook_revisions WHERE page=? AND version=?',
      current.id, current.head)?.tree, 'Page content removed. Review its history before continuing.', 409)
    const key = current?.id ?? id()
    assertPageImages(key, tree.doc)
    if (!current) {
      const next = one('SELECT COALESCE(MAX(position),0)+1 next FROM notebook_pages WHERE notebook=?', notebook).next
      run('INSERT INTO notebook_pages VALUES(?,?,NULL,?,?,0,NULL)', key, notebook, next, name)
    }
    run('INSERT INTO notebook_revisions VALUES(?,?,?,?,?,?)', key, base + 1, name, JSON.stringify(tree), actor, Date.now())
    run('INSERT INTO notebook_fts(page,version,text) VALUES(?,?,?)', key, base + 1, pageText(tree))
    run('UPDATE notebook_pages SET title=?,head=? WHERE id=? AND head=?', name, base + 1, key, base)
    return { id: key, notebook, version: base + 1 }
  })
}

export function listNotebooks(actor: string, space: string) {
  access(actor, space)
  return all('SELECT id,title FROM notebooks WHERE space=? ORDER BY rowid', space).map((notebook) => ({
    ...notebook,
    pages: all(`SELECT p.id,p.parent,p.position,p.title,p.head,substr(f.text,1,140) excerpt
      FROM notebook_pages p LEFT JOIN notebook_fts f ON f.page=p.id AND f.version=p.head
      WHERE p.notebook=? ORDER BY p.position`, notebook.id),
  }))
}

export function readPage(actor: string, space: string, page: string, version?: number) {
  access(actor, space)
  const row = one(`SELECT p.id,p.notebook,p.title,p.head,p.source_document,n.space FROM notebook_pages p
    JOIN notebooks n ON n.id=p.notebook WHERE p.id=? AND n.space=?`, page, space)
  requireThat(row)
  const revision = one(`SELECT r.version,r.title,r.tree,r.actor,p.name author,r.at
    FROM notebook_revisions r JOIN people p ON p.id=r.actor WHERE r.page=? AND r.version=?`,
    page, version ?? row.head)
  requireThat(revision)
  return { ...row, ...revision, removed: revision.tree === null,
    tree: revision.tree === null ? { schema: 1, doc: { type: 'doc', content: [] } } : JSON.parse(revision.tree) as PageTree,
    why: revision.tree === null ? null : transferProof(row.id, revision.version, space) }
}

export function pageVersions(actor: string, space: string, page: string) {
  access(actor, space)
  requireThat(one(`SELECT 1 FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
    WHERE p.id=? AND n.space=?`, page, space))
  return all(`SELECT r.version,r.title,r.actor,p.name author,r.at,r.tree IS NULL removed FROM notebook_revisions r
    JOIN people p ON p.id=r.actor WHERE r.page=? ORDER BY r.version DESC`, page)
}

export function searchPages(actor: string, space: string, query: string) {
  access(actor, space)
  const text = word(query, 200).replace(/"/g, '""')
  return all(`SELECT p.id,p.notebook,p.title,p.head,substr(f.text,1,240) excerpt
    FROM notebook_fts f JOIN notebook_pages p ON p.id=f.page AND p.head=f.version
    JOIN notebooks n ON n.id=p.notebook
    WHERE n.space=? AND notebook_fts MATCH ? LIMIT 50`, space, '"' + text + '"')
}

export function restorePage(actor: string, space: string, epoch: number, page: string,
  from: number, base: number, operation: string) {
  checkGrant(actor, space, epoch, 'editor')
  requireThat(Number.isSafeInteger(from) && from > 0 && Number.isSafeInteger(base) && base > from,
    'Choose an earlier revision', 400)
  return once(actor, space, 'restore', operation, { epoch, page, from, base }, () => {
    const current = one(`SELECT p.head FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
      WHERE p.id=? AND n.space=?`, page, space)
    requireThat(current && current.head === base, 'Page changed. Compare before restoring.', 409)
    requireThat(!one('SELECT 1 FROM notebook_pages WHERE id=? AND source_document IS NOT NULL', page),
      'Imported document is read-only during migration.', 409)
    const selected = one('SELECT title,tree FROM notebook_revisions WHERE page=? AND version=?', page, from)
    requireThat(selected?.tree, 'Revision unavailable')
    const next = base + 1
    run('INSERT INTO notebook_revisions VALUES(?,?,?,?,?,?)', page, next, selected.title,
      selected.tree, actor, Date.now())
    run('INSERT INTO notebook_fts(page,version,text) VALUES(?,?,?)', page, next,
      pageText(JSON.parse(selected.tree)))
    run('UPDATE notebook_pages SET title=?,head=? WHERE id=? AND head=?', selected.title, next, page, base)
    return { id: page, version: next, restoredFrom: from }
  })
}

export function pageText(tree: PageTree) {
  const words: string[] = []
  function visit(node: any) {
    if (node.type === 'text' && typeof node.text === 'string') words.push(node.text)
    else if (Array.isArray(node.content)) node.content.forEach(visit)
  }
  tree.doc.content.forEach(visit)
  return words.join(' ')
}
