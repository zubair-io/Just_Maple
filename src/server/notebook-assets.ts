import { access, db, id, one, requireThat, run } from './store'

const maxImageBytes = 10 * 1024 * 1024
const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

db.exec(`CREATE TABLE IF NOT EXISTS notebook_assets(
  id TEXT PRIMARY KEY, page TEXT NOT NULL REFERENCES notebook_pages(id) ON DELETE CASCADE,
  digest TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL,
  actor TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE(page,digest));
CREATE INDEX IF NOT EXISTS notebook_assets_by_page ON notebook_assets(page);`)

function imageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp'
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(String.fromCharCode(...bytes.slice(0, 6)))) return 'image/gif'
  return null
}

export function saveNotebookImage(actor: string, space: string, epoch: number,
  page: string, mime: string, bytes: Uint8Array) {
  const grant = access(actor, space, 'editor')
  requireThat(Number.isSafeInteger(epoch) && grant.epoch === epoch, 'Space changed. Refresh before editing.', 409)
  requireThat(bytes.length > 0 && bytes.length <= maxImageBytes, 'Image is too large', 413)
  requireThat(imageTypes.includes(mime as typeof imageTypes[number]) && imageType(bytes) === mime,
    'Invalid image bytes', 400)
  const digest = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
  return db.transaction(() => {
    requireThat(one(`SELECT 1 FROM notebook_pages p JOIN notebooks n ON n.id=p.notebook
      WHERE p.id=? AND n.space=? AND p.source_document IS NULL`, page, space), 'Page unavailable', 404)
    const prior = one('SELECT id,mime FROM notebook_assets WHERE page=? AND digest=?', page, digest)
    if (prior) return { id: prior.id, mime: prior.mime }
    const key = id()
    run('INSERT INTO notebook_assets VALUES(?,?,?,?,?,?,?)', key, page, digest, mime, bytes, actor, Date.now())
    return { id: key, mime }
  }).immediate()
}

export function readNotebookImage(actor: string, asset: string) {
  const row = one(`SELECT a.mime,a.bytes,n.space FROM notebook_assets a
    JOIN notebook_pages p ON p.id=a.page JOIN notebooks n ON n.id=p.notebook WHERE a.id=?`, asset)
  requireThat(row, 'Image unavailable', 404)
  const grant = access(actor, row.space)
  return { mime: row.mime as string, bytes: new Uint8Array(row.bytes as Uint8Array),
    space: row.space as string, epoch: grant.epoch as number }
}

export function assertPageImages(page: string, doc: { content: unknown[] }) {
  const images: string[] = []
  function visit(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const node = value as { type?: string; attrs?: { asset?: string }; content?: unknown[] }
    if (node.type === 'image') images.push(node.attrs!.asset!)
    for (const child of node.content ?? []) visit(child)
  }
  for (const node of doc.content) visit(node)
  for (const asset of new Set(images))
    requireThat(one('SELECT 1 FROM notebook_assets WHERE id=? AND page=?', asset, page),
      'Image belongs to another page', 400)
}

export async function boundedImageBody(req: Request) {
  const supplied = req.headers.get('Content-Length')
  const length = supplied === null ? null : Number(supplied)
  if (length !== null) requireThat(Number.isSafeInteger(length) && length > 0 && length <= maxImageBytes,
    'Image is too large', 413)
  const reader = req.body?.getReader()
  requireThat(reader, 'Image is empty', 400)
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > maxImageBytes) { await reader.cancel(); requireThat(false, 'Image is too large', 413) }
    chunks.push(value)
  }
  requireThat(size > 0 && (length === null || size === length), 'Incomplete image', 400)
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  return bytes
}
