// Local visual and browser tests only. This file and the identity fixture
// are excluded from the production Worker and static asset directory.
import { createServer } from 'node:https'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { WebSocketServer } from 'ws'
import { origin, runtime } from './runtime.mjs'
import { seed } from './seed.mjs'
import { model } from './search-fixture.mjs'
import { mkdirSync } from 'node:fs'
const port = Number(process.env.UI_PORT || 4457)
const dir = 'generated/localhost' + (port === 4457 ? '' : '/' + port)
mkdirSync(dir, { recursive: true })
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=localhost',
    '-days',
    '1',
    '-keyout',
    dir + '/key.pem',
    '-out',
    dir + '/cert.pem',
  ],
  { stdio: 'ignore' },
)
const local = 'https://127.0.0.1:' + port
const m = await runtime({
  artifact: process.env.EDGE_BUNDLE,
  model: process.env.POGGLE_TEST_AI ? model : undefined,
})
if (!process.env.EMPTY) {
  const { project, first, second, third, shared, tasks } = await seed(m)
  writeFileSync(dir + '/test-data.json', JSON.stringify({ project, first, second, third, shared, tasks }))
}
function headers(req) {
  const h = { ...req.headers }
  delete h.host
  delete h.connection
  delete h['accept-encoding']
  delete h['content-length']
  if (h.origin === local) h.origin = origin
  return h
}
const server = createServer(
  { key: readFileSync(dir + '/key.pem'), cert: readFileSync(dir + '/cert.pem') },
  async (req, res) => {
    try {
      const body = []
      for await (const chunk of req) body.push(chunk)
      const out = await m.dispatchFetch(origin + req.url, {
        method: req.method,
        headers: headers(req),
        ...(body.length ? { body: Buffer.concat(body) } : {}),
        redirect: 'manual',
      })
      for (const [k, v] of out.headers) {
        if (
          ['content-length', 'set-cookie', 'transfer-encoding', 'content-encoding', 'connection'].includes(
            k,
          )
        )
          continue
        res.setHeader(k, k === 'location' && v.startsWith(origin) ? v.replace(origin, local) : v)
      }
      const cookies = out.headers.getSetCookie()
      if (cookies.length) res.setHeader('set-cookie', cookies)
      res.writeHead(out.status)
      res.end(Buffer.from(await out.arrayBuffer()))
    } catch (e) {
      console.warn('Local transport failed', e.message)
      res.writeHead(500)
      res.end()
    }
  },
)
const live = new WebSocketServer({ noServer: true })
server.on('upgrade', async (req, socket, head) => {
  try {
    const out = await m.dispatchFetch(origin + req.url, {
      headers: { ...headers(req), upgrade: 'websocket' },
    })
    if (out.status !== 101) {
      socket.destroy()
      return
    }
    const edge = out.webSocket
    live.handleUpgrade(req, socket, head, (client) => {
      edge.addEventListener('message', (e) => {
        if (client.readyState === 1) client.send(e.data)
      })
      edge.addEventListener('close', () => client.close())
      client.on('message', (data) => {
        try {
          edge.send(data.toString())
        } catch {}
      })
      client.once('close', () => {
        try {
          edge.close(1000)
        } catch {}
      })
      client.on('error', () => {})
      edge.accept()
    })
  } catch {
    socket.destroy()
  }
})
server.listen(port, '127.0.0.1', () => console.log('Test origin', local))
async function cleanup() {
  server.close()
  await m.dispose()
  process.exit(0)
}
process.on('SIGINT', cleanup)
process.on('SIGTERM', cleanup)
