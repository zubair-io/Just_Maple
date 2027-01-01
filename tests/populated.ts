// Test-only preload. Seed the existing two virtual passkey profiles after
// admission, in the host's own transaction with its recovery journal attached.
import { db, one, run, id, append, save, event } from '../src/server/store'
if (!process.env.JM_DATA?.startsWith(process.cwd() + '/.local/trial.'))
  throw Error('Disposable trial required')
const seed = setInterval(() => {
  const space = one("SELECT id FROM spaces WHERE name='Notebooks'")
  if (!space || one('SELECT count(*) n FROM members WHERE space=?', space.id).n !== 2) return
  clearInterval(seed)
  db.transaction(() => {
    const owner = one("SELECT person FROM members WHERE space=? AND role='owner'", space.id).person
    const editor = one("SELECT person FROM members WHERE space=? AND role='editor'", space.id).person
    const viewer = id()
    run('INSERT INTO people VALUES(?,?,1,NULL)', viewer, 'Casey')
    run("INSERT INTO members VALUES(?,?,'viewer')", space.id, viewer)
    run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', space.id)
    event(owner, space.id, 'role')
    const month = process.env.JM_MONTH === '1'
    if (month) {
      const doc = one('SELECT id FROM documents WHERE space=?', space.id)
      save(
        owner,
        space.id,
        doc.id,
        1,
        'Acceptance checklist',
        'Save each draft. Preserve the original title.',
        id(),
      )
    }
    const archives: string[] = []
    for (let i = 0; i < 18; i++) {
      const s = id(),
        doc = id()
      run('INSERT INTO spaces VALUES(?,?,?,1,NULL,0)', s, 'Archive ' + i, 'book')
      run("INSERT INTO members VALUES(?,?,'owner')", s, owner)
      if (!month) run("INSERT INTO members VALUES(?,?,'editor')", s, editor)
      archives.push(s)
      if (!month)
        for (let j = i; j < 10000; j += 18) append(owner, s, 'Synthetic request ' + j, null, 'Confirmed ' + j)
      let head = 0
      for (let j = i; j < (month ? 997 : 998); j += 18)
        head = save(owner, s, doc, head, 'Archive', 'Synthetic body ' + j, id())
    }
    if (month) {
      const start = Date.now() - 30 * 86400000
      for (let j = 0; j < 10000; j++) {
        const shared = j % 4 === 0
        const text =
          j === 0
            ? 'Notebooks pilot code was LARCH912'
            : (shared ? 'Writing plans ' : 'Other subject ZZZ413 ') + j
        const message = append(owner, shared ? space.id : archives[j % archives.length], text)
        run('UPDATE messages SET at=? WHERE id=?', start + Math.floor((j * 30) / 10000) * 86400000, message)
      }
    }
  })()
}, 60)
