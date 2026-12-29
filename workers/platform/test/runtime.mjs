import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from 'miniflare'
import { build } from 'esbuild'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
export const origin = 'https://poggle.admetos.si'
export const org = 'org_acme'
export const testVersion = 'e177ed59-3525-44fb-a5a6-df4e241f2031'
export async function runtime({ persist, artifact, access, extra = [], secrets = {}, model } = {}) {
  const ms = artifact
    ? readFileSync(artifact, 'utf8')
    : (
        await build({
          entryPoints: ['src/index.ts'],
          bundle: true,
          platform: 'node',
          target: 'es2023',
          nodePaths: [resolve('node_modules')],
          external: ['cloudflare:workers', 'node:*'],
          format: 'esm',
          write: false,
          logLevel: 'error',
        })
      ).outputFiles[0].text
  const config = {
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
    modules: true,
  }
  const m = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      cf: false,
      log: new Log(LogLevel.WARN),
      verbose: false,
      ...(persist ? { resourcePersistencePath: persist } : {}),
      workers: [
        {
          ...config,
          name: 'poggle-platform',
          script: ms,
          bindings: {
            PROOF_WRAPPER: Buffer.alloc(32, 0x33).toString('base64'),
            RELEASE: { id: testVersion },
            ...secrets,
          },
          durableObjects: { WORKSPACES: { className: 'Workspace', useSQLite: true } },
          serviceBindings: {
            ...(model ? { AI: { name: 'test-embedding', entrypoint: 'Inference' } } : {}),
            ACCESS: { name: 'access', entrypoint: access ? 'PoggleAccess' : 'Fixture' },
            ASSETS: async (req) => {
              const root = resolve(fileURLToPath(new URL('../generated/site/', import.meta.url)))
              const path = resolve(root, '.' + new URL(req.url).pathname)
              if (!path.startsWith(root + '/') || !existsSync(path))
                return new Response('missing', { status: 404 })
              const mime = {
                '.js': 'text/javascript',
                '.css': 'text/css',
                '.html': 'text/html',
                '.png': 'image/png',
                '.woff2': 'font/woff2',
                '.mp3': 'audio/mpeg',
                '.svg': 'image/svg+xml',
                '.md': 'text/markdown',
                '.toml': 'text/plain',
                '.zip': 'application/zip',
                '.mjs': 'application/javascript',
              }
              return new Response(readFileSync(path), {
                headers: { 'content-type': mime[extname(path)] ?? 'application/octet-stream' },
              })
            },
          },
        },
        {
          ...config,
          name: 'access',
          ...(access || { script: readFileSync(new URL('./fixture-access.mjs', import.meta.url), 'utf8') }),
        },
        ...(model ? [{ ...config, name: 'test-embedding', script: model }] : []),
        ...extra,
      ],
    }),
  )
  await m.ready
  return m
}
export function http(m) {
  const headers = (token = 'demo.owner', workspace = org) => ({
    'content-type': 'application/json',
    'x-poggle-workspace': workspace,
    ...(token?.startsWith('demo.')
      ? { origin, cookie: '__Host-poggle-session=' + token, 'x-poggle-client': 'workspace' }
      : token
        ? { authorization: 'Bearer ' + token }
        : {}),
  })
  async function post(path, payload, token, workspace, extra = {}) {
    const res = await m.dispatchFetch(origin + path, {
      method: 'POST',
      headers: { ...headers(token, workspace), ...extra },
      body: JSON.stringify(payload),
    })
    const data = await res.text()
    try {
      return { status: res.status, body: JSON.parse(data), headers: res.headers }
    } catch {
      throw Error('Unexpected HTTP ' + res.status + ': ' + data.slice(0, 260))
    }
  }
  const command = (op, input = {}, token, key = crypto.randomUUID(), workspace) =>
    post('/api/v1/command', { op, input, key }, token, workspace)
  async function send(...args) {
    const { body, status } = await command(...args)
    if (status !== 200) throw Error(args[0] + ' ' + status + ' ' + JSON.stringify(body.error))
    return body.data
  }
  async function grant(project, name = 'Fleet', permissions = ['read', 'work', 'verify']) {
    const r = await post('/api/v1/grants', {
      action: 'create',
      hours: 24,
      project,
      name,
      permissions,
      key: crypto.randomUUID(),
    })
    if (!r.body.data) throw Error('Grant failed ' + JSON.stringify(r.body))
    return r.body.data
  }
  return { headers, command, send, post, grant }
}
