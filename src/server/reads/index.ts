import { words } from './words'
import { access, db, run, requireThat } from '../store'
import { type CheckedRead, clean } from './contract'
import { documents } from './documents'

const registered: readonly CheckedRead[] = [documents, words]
export const recognizes = (clause: string) => registered.some((read) => read.matches(clause))

db.exec(`
CREATE TABLE IF NOT EXISTS read_receipts(
 message TEXT PRIMARY KEY,actor TEXT,space TEXT,epoch INTEGER,capability TEXT,version INTEGER,
 document TEXT,revision INTEGER,value INTEGER,checked INTEGER);
CREATE TRIGGER IF NOT EXISTS revoke_scoped_reads AFTER DELETE ON members BEGIN
 DELETE FROM read_receipts WHERE actor=old.person AND space=old.space
 AND message IN (SELECT id FROM messages WHERE scope=old.person);
 UPDATE messages SET answer='Result no longer available'
 WHERE actor=old.person AND scope=old.person AND protected=old.space;
END;`)

export function readNow(actor: string, scope: string, clause: string, alias: string) {
  const matches = registered.filter((r) => r.matches(clean(clause)))
  if (matches.length !== 1 || actor === scope) return null
  const read = matches[0]
  const space = access(actor, scope, read.minimumRole)
  requireThat(!space.archived)
  const input = Object.freeze({ scope, name: space.name, alias, clause })
  const started = performance.now()
  const result = read.execute(input)
  if (!result) return null
  const checked = Number.isSafeInteger(result.value) && result.value >= 0 && read.verify(input, result)
  requireThat(
    checked && performance.now() - started <= read.timeoutMs,
    'Could not verify this read. Try again.',
    409,
  )
  return {
    answer: checked,
    record(message: string) {
      run(
        'INSERT INTO read_receipts VALUES(?,?,?,?,?,?,?,?,?,?)',
        message,
        actor,
        scope,
        space.epoch,
        read.id,
        read.version,
        result.document ?? null,
        result.revision ?? null,
        result.value,
        Date.now(),
      )
    },
  }
}
