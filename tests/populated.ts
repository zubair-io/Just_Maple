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
    for (let i = 0; i < 18; i++) {
      const s = id(),
        doc = id()
      run('INSERT INTO spaces VALUES(?,?,?,1,NULL,0)', s, 'Archive ' + i, 'book')
      run("INSERT INTO members VALUES(?,?,'owner')", s, owner)
      run("INSERT INTO members VALUES(?,?,'editor')", s, editor)
      for (let j = i; j < 10000; j += 18) append(owner, s, 'Synthetic request ' + j, null, 'Confirmed ' + j)
      let head = 0
      for (let j = i; j < 998; j += 18)
        head = save(owner, s, doc, head, 'Archive', 'Synthetic body ' + j, id())
    }
  })()
}, 60)
