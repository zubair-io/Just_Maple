import assert from 'node:assert/strict'
import './app/home'
const { auth } = await import('../src/server/auth')
const { one, origin } = await import('../src/server/store')
const setup = (process.env.JM_SETUP = crypto.randomUUID())
const start = (browser?: Request) => auth('begin', { kind: 'register', name: 'Owner', setup }, null, browser)
const first = await start()
const cookie = first.headers.get('Set-Cookie')!
assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=300/)
const browser = new Request(origin, { headers: { Cookie: cookie.split(';')[0] } })
await assert.rejects(start(), /Setup in progress/)
const replacement = await start(browser)
const { key } = await first.json()
await assert.rejects(auth('finish', { key }, null, browser), /Setup replaced/)
await assert.rejects(start(browser), /Setup in progress/)
const now = Date.now()
Date.now = () => now + 301000
await assert.rejects(auth('finish', { key: (await replacement.json()).key }, null), /expired/)
assert.equal((await start()).status, 200)
for (const table of ['people', 'credentials', 'sessions'])
  assert.equal(one('SELECT COUNT(*) AS n FROM ' + table).n, 0)
