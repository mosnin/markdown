import { build } from 'esbuild'
import { buildReader } from './build-reader.mjs'
import { tsImport } from 'tsx/esm/api'
import { createHash } from 'node:crypto'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rm, mkdir, cp, readFile, writeFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)
const output = resolve('generated/site')
const staging = resolve('generated/build')
const release = process.argv.includes('--release')
const hasMedia = existsSync('.private/assignments.json')
if (release && !hasMedia)
  throw new Error(
    'Run scripts/import-assets.py with the Poggle review and approved Product Pro catalog before a release.',
  )
await rm(staging, { recursive: true, force: true })
await mkdir(join(staging, 'assets'), { recursive: true })
const shortcuts = {}
if (hasMedia) {
  const cues = JSON.parse(await readFile('.private/assignments.json', 'utf8'))
  if (release && Object.keys(cues).length !== 16) throw new Error('Missing product audio')
  for (const key of ['icon.png', 'admetos.png', 'inter.woff2', 'inter-license.txt'])
    await cp('.private/' + key, join(staging, key))
  for (const [event, file] of Object.entries(cues)) {
    const audio = await readFile('.private/sounds/' + file)
    const id = createHash('sha256').update(audio).digest('hex').slice(0, 12)
    const path = 'assets/' + id + '-' + file
    await writeFile(join(staging, path), audio)
    shortcuts[event] = '/' + path
  }
} else {
  // A source checkout can be built without private assets. Production
  // builds must use the approved files. No unlicensed substitutions.
  console.warn('Local source build without licensed media. Audio controls will be disabled.')
}
await cp('ui/login.css', join(staging, 'login.css'))
await writeFile(join(staging, 'robots.txt'), 'User-agent: *\nDisallow: /\n')
if (existsSync('../../skills')) {
  const skills = join(staging, 'skills')
  // Only reviewed public skills and the standalone SDK are downloadable.
  for (const name of [
    'poggle',
    'poggle-verify',
    'poggle-spaces',
    'poggle-witness',
    'poggle-changes',
    'poggle-observe',
    'poggle-tools',
    'poggle-memory',
    'poggle-library',
    'poggle-workflows',
    'poggle-capacity',
    'poggle-delivery',
    'poggle-effects',
    'poggle-processors',
    'poggle-reader',
    'poggle-gateway',
    'poggle-connection',
    'poggle-registration',
    'poggle-collection',
    'poggle-fleet',
    'poggle-fleet-mix',
    'poggle-submissions',
    'poggle-graph',
    'poggle-products',
    'poggle-source-review',
    'poggle-results',
    'poggle-deliveries',
    'poggle-evidence',
    'poggle-map',
  ]) {
    await cp(join('../../skills', name), join(skills, name), {
      recursive: true,
      filter: (path) =>
        !path.split('/').at(-1).startsWith('.') &&
        (!path.split('/').at(-1).includes('.') || path.endsWith('.md')),
    })
  }
  const cli = join(skills, 'poggle/scripts/poggle.mjs')
  await build({
    entryPoints: ['sdk/poggle.mjs'],
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    outfile: cli,
    legalComments: 'eof',
  })
  const license = await readFile('node_modules/jose/LICENSE.md', 'utf8')
  await writeFile(join(skills, 'poggle/scripts/third-party.txt'), license)
  await cp('sdk/KIT.md', join(skills, 'README.md'))
  await writeFile(
    join(skills, 'codex.example.toml'),
    '[mcp_servers.poggle]\nurl = "https://admetos.si/mcp/apps/poggle"\nbearer_token_env_var = "POGGLE_TOKEN"\n',
  )
  const files = (await readdir(skills, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(skills.length + 1))
    .sort()
  const lines = await Promise.all(
    files.map(
      async (file) =>
        createHash('sha256')
          .update(await readFile(join(skills, file)))
          .digest('hex') +
        '  ' +
        file,
    ),
  )
  const { buildZip, parseZip } = await tsImport('../../../src/lib/zip.ts', import.meta.url)
  const entries = Object.fromEntries(
    await Promise.all(files.map(async (file) => [file, await readFile(join(skills, file), 'utf8')])),
  )
  entries['SHA256SUMS.txt'] = lines.join('\n') + '\n'
  const zip = buildZip(entries)
  const roundTrip = parseZip(zip)
  for (const [path, data] of Object.entries(entries))
    if (roundTrip.get(path) !== data) throw Error('Kit mismatch for ' + path)
  await writeFile(join(skills, 'poggle-kit.zip'), zip)
  lines.push(createHash('sha256').update(zip).digest('hex') + '  poggle-kit.zip')
  await writeFile(join(skills, 'SHA256SUMS.txt'), lines.join('\n') + '\n')
}
const result = await build({
  entryPoints: ['ui/main.tsx'],
  bundle: true,
  external: ['/inter.woff2'],
  splitting: true,
  format: 'esm',
  outdir: join(staging, 'assets'),
  platform: 'browser',
  jsx: 'automatic',
  minify: true,
  metafile: true,
  entryNames: '[name]-[hash]',
  chunkNames: 'chunk-[hash]',
  target: ['es2022', 'safari16'],
  define: {
    'process.env.NODE_ENV': '"production"',
    __CUES__: JSON.stringify(shortcuts),
    __MEDIA__: JSON.stringify(hasMedia),
  },
  legalComments: 'external',
  logLevel: 'silent',
})
const files = Object.entries(result.metafile.outputs)
const app = files.find(([, v]) => v.entryPoint === 'ui/main.tsx')
if (!app) throw Error('No application entry')
const path = (f) => '/assets/' + f.split('/').at(-1)
const css = app[1].cssBundle
const shell = `<!doctype html><html lang="en" data-theme="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light"><meta name="robots" content="noindex, nofollow">
<title>Poggle</title>
${hasMedia ? '<link rel="icon" href="/icon.png"><link rel="preload" href="/inter.woff2" as="font" type="font/woff2" crossorigin>' : ''}
<link rel="stylesheet" href="${path(css)}">
<script type="module" src="${path(app[0])}"></script>
</head><body><div id="root"></div><noscript>Enable JavaScript to open Poggle.</noscript></body></html>`
await writeFile(join(staging, 'shell.html'), shell)
const report = { cues: Object.keys(shortcuts).length, scripts: {}, blueprint: await buildReader(staging) }
for (const [file] of files.filter(([f]) => /\.(js|css)$/.test(f))) {
  const content = await readFile(file)
  report.scripts[path(file)] = { bytes: content.length, gzip: gzipSync(content).length }
}
await rm(output, { recursive: true, force: true })
await cp(staging, output, { recursive: true })
console.log(report)
