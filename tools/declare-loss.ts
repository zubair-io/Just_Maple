// Run on the stopped home. Never accept a recipient or expose account data.
import '../src/server/host-lease'
import { existsSync } from 'node:fs'
import { dir, origin } from '../src/server/location'

const [scope, ...extra] = process.argv.slice(2)
if (
  !process.env.JM_DATA ||
  !process.env.JM_ORIGIN ||
  !scope ||
  extra.length ||
  !existsSync(dir + '/app.sqlite')
)
  throw Error(
    'Set JM_DATA and JM_ORIGIN for an existing stopped home. Pass one Space ID and supply a public reason on stdin.',
  )
const reason = (await Bun.stdin.text()).trim()
if (!reason || reason.length > 240)
  throw Error('Supply a reason of 1 to 240 characters visible to all members.')
const { db } = await import('../src/server/store')
const { invalidate } = await import('../src/server/api')
const { attachJournal } = await import('../src/server/journal')
const { declareLoss } = await import('../src/server/succession')
const journal = process.env.JM_RECOVERY_JOURNAL || dir + '/authority.sqlite'
if (!existsSync(journal)) throw Error('Original authority journal required')
attachJournal(db, journal, origin)
const caseId = declareLoss(scope, reason, invalidate)
db.close()
console.log('Read-only case opened', caseId)
