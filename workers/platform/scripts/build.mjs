import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rm, mkdir, cp, readFile, writeFile } from 'node:fs/promises'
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
  await cp('../../skills', join(staging, 'skills'), {
    recursive: true,
    filter: (path) => !path.includes('.DS_Store'),
  })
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
const report = { cues: Object.keys(shortcuts).length, scripts: {} }
for (const [file] of files.filter(([f]) => /\.(js|css)$/.test(f))) {
  const content = await readFile(file)
  report.scripts[path(file)] = { bytes: content.length, gzip: gzipSync(content).length }
}
await rm(output, { recursive: true, force: true })
await cp(staging, output, { recursive: true })
console.log(report)
