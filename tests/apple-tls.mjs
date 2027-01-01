// Disposable iPhone Simulator rehearsal. Serve only the loopback app and
// report successful static asset and state requests without logging bodies.
import { createServer } from 'node:https'
import { request } from 'node:http'
import { readFileSync } from 'node:fs'
const file = (name) => readFileSync(process.env.JM_DATA + '/' + name)
const server = createServer({ key: file('leaf.key'), cert: file('leaf.pem') }, (req, res) => {
  if (
    req.headers.host !== 'localhost:4498' ||
    (!['/', '/state', '/auth/begin', '/auth/finish'].includes(req.url) &&
      !/^\/[A-Za-z0-9_.-]+\.(js|css|woff2)$/.test(req.url))
  ) {
    res.writeHead(404).end()
    return
  }
  const upstream = request(
    { hostname: '127.0.0.1', port: 4499, path: req.url, method: req.method, headers: req.headers },
    (reply) => {
      if (reply.statusCode === 200) console.log(req.method, req.url)
      res.writeHead(reply.statusCode, reply.headers)
      reply.pipe(res)
    },
  )
  upstream.on('error', () => res.writeHead(502).end())
  req.pipe(upstream)
})
server.listen(4498, '127.0.0.1')
