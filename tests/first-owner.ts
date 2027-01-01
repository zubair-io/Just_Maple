import assert from 'node:assert/strict'
import './app/home'
const { auth } = await import('../src/server/auth')
const { one, origin } = await import('../src/server/store')
const start = () => auth('begin', { kind: 'register', name: 'Person' }, null)
const first = await start()
const cookie = first.headers.get('Set-Cookie')!
assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=300/)
const browser = new Request(origin, { headers: { Cookie: cookie.split(';')[0] } })
const independent = await start()
assert.notEqual(independent.headers.get('Set-Cookie'), cookie)
const { key } = await first.json()
await assert.rejects(auth('finish', { key }, null), /original browser/)
const now = Date.now()
Date.now = () => now + 301000
await assert.rejects(auth('finish', { key: (await independent.json()).key }, null), /expired/)
assert.equal((await start()).status, 200)
for (const table of ['people', 'credentials', 'sessions'])
  assert.equal(one('SELECT COUNT(*) AS n FROM ' + table).n, 0)
