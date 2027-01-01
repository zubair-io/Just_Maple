import { db, id, one, run, event } from '../src/server/store'
import { existsSync, writeFileSync } from 'node:fs'
const dir = process.env.JM_DATA
if (!dir?.startsWith(process.cwd() + '/.local/trial.')) throw Error('Disposable trial required')
let size = 0
const timer = setInterval(() => {
  const count = [4, 20, 100].find((n) => n > size && existsSync(dir + '/add-' + n))
  if (!count) return
  const actor = one('SELECT id FROM people ORDER BY rowid LIMIT 1').id
  db.transaction(() => {
    for (let n = size + 1; n <= count; n++) {
      const key = id()
      const name =
        ['Maple', 'Family', 'Home', 'Research'][n - 1] ||
        (n === 5 ? 'Forschungsdokumentation für die Verkehrsinfrastruktur' : 'Study ' + n)
      run('INSERT INTO spaces VALUES(?,?,?,1,NULL,0)', key, name, ['book', 'house', 'bulb', 'flag'][n % 4])
      run("INSERT INTO members VALUES(?,?,'owner')", key, actor)
      if (n === 2 || n >= 6) {
        for (let i = 0; i < (n === 100 ? 12 : 1); i++) {
          const person = id()
          run('INSERT INTO people VALUES(?,?,0,NULL)', person, 'Reader ' + n + '-' + i)
          run(
            "INSERT INTO invitations VALUES(?,?,?,?,'viewer',?,?)",
            id(),
            id(),
            key,
            actor,
            Date.now() + 3600000 - n * 1000 - i,
            person,
          )
        }
      }
      event(actor, key, 'create')
    }
  })()
  size = count
  writeFileSync(dir + '/added-' + size, '')
  if (size === 100) clearInterval(timer)
}, 100)
