// Build a disposable Architecture Pro review input without fixtures, local
// secrets, generated files or dependencies. The native files imported by the
// Worker and the checked-in product map belong to the measured surface.
import ts from 'typescript'
import { emitModules } from './module-graph.mjs'
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve, join, dirname, relative, extname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
const root = resolve('../..')
const out = resolve(process.argv[2] || 'generated/architecture')
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const runtime = process.argv[3] === '--runtime'
const written = new Set()
const paths = ['src', 'shared', 'sdk']
const names = new Set(['.js', '.ts', '.mjs', '.json', '.mts', '.tsx', '.jsx'])
const queue = paths.flatMap((dir) =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && names.has(extname(e.name)))
    .map((e) => join(e.parentPath, e.name)),
)
assert(!existsSync(out) || readdirSync(out).length === 0, 'Choose an empty output directory')
function put(file, body) {
  const target = join(out, file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, body, { flag: 'wx' })
}
while (queue.length) {
  const file = resolve(queue.pop())
  if (written.has(file)) continue
  const name = relative(root, file)
  assert(/^(workers\/platform\/(src|shared|sdk)|src|blueprints\/poggle)\//.test(name), name)
  const body = readFileSync(file, 'utf8')
  written.add(file)
  put(join(runtime ? 'sources' : 'tree', name), body)
  if (extname(file) === '.json') continue
  for (const { fileName } of ts.preProcessFile(body, true, true).importedFiles) {
    const parent = fileName.startsWith('@/')
      ? join(root, 'src', fileName.slice(2))
      : fileName.startsWith('.')
        ? resolve(dirname(file), fileName)
        : null
    if (!parent) continue
    const target = ['', '.ts', '.mjs', '.tsx', '/index.ts']
      .map((e) => parent + e)
      .find((p) => existsSync(p) && statSync(p).isFile())
    assert(target, 'Unresolved source dependency ' + fileName + ' in ' + name)
    queue.push(target)
  }
}
const p = 'workers/platform/'
const policy = {
  limits: { cycles: 0 },
  forbid: [
    ['shared/', 'src/'],
    ['sdk/', 'src/'],
    ['src/', 'sdk/'],
  ].map((pair) => pair.map((x) => p + x)),
  entrypoints: [p + 'src/index.ts', p + 'sdk/poggle.mjs'],
}
const rules = runtime ? await emitModules({ root, out, head, policy, written, put }) : policy
put('tree/architecture.json', JSON.stringify(rules))
put(
  'framework.json',
  JSON.stringify({
    schema: 'framework.project.v1',
    product: 'poggle',
    revision: head,
    inputs: { 'architecture-pro': 'tree' },
  }),
)
console.log('Prepared', written.size, 'files at', out)
