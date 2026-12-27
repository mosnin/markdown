// Architecture Pro reads modules, while TypeScript declarations and JSON
// files do not use its module syntax. Emit a separate ESM view from the
// Worker and Node entry points. Retain the original analysis independently.
import { build, transform } from 'esbuild'
import ts from 'typescript'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, resolve, relative, extname } from 'node:path'
import { createHash } from 'node:crypto'
const sha = (s) => createHash('sha256').update(s).digest('hex')
const config = {
  platform: 'neutral',
  format: 'esm',
  target: 'es2022',
  tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
}
async function inventory(entryPoints, absWorkingDir) {
  const { metafile } = await build({
    ...config,
    entryPoints,
    absWorkingDir,
    packages: 'external',
    bundle: true,
    metafile: true,
    write: false,
    outdir: 'analysis-only',
  })
  return metafile.inputs
}
export async function emitModules({ root, out, head, policy, written, put }) {
  // Use complete extensions to keep e.g. a JSON module distinct from a TS
  // module with the same stem. No declarations are executable entry points.
  const view = (path) => relative(root, resolve(path)) + '.mjs'
  const entry = policy.entrypoints.map((e) => relative(process.cwd(), resolve(root, e)))
  const original = await inventory(entry, process.cwd())
  const records = {}
  for (const [file, input] of Object.entries(original)) {
    assert(written.has(resolve(file)), 'Runtime module absent from source inventory ' + file)
    const rel = view(file)
    const loader = extname(file) === '.mjs' ? 'js' : extname(file).slice(1)
    const source = readFileSync(file, 'utf8')
    const transformed = await transform(source, { ...config, loader, sourcefile: file })
    assert.deepEqual(transformed.warnings, [])
    let body = transformed.code
    const refs = new Map(input.imports.filter((r) => !r.external).map((r) => [r.original, view(r.path)]))
    for (const { fileName, pos } of ts.preProcessFile(body, true, true).importedFiles.reverse()) {
      if (!refs.has(fileName)) continue
      assert.equal(body.slice(pos + 1, pos + 1 + fileName.length), fileName)
      const path = relative(dirname(rel), refs.get(fileName))
      body =
        body.slice(0, pos + 1) +
        (path.startsWith('.') ? path : './' + path) +
        body.slice(pos + 1 + fileName.length)
    }
    put('tree/' + rel, body)
    records[rel] = { file: relative(root, resolve(file)), source: sha(source), module: sha(body) }
  }
  const entrypoints = entry.map(view)
  const emitted = await inventory(entrypoints, resolve(out, 'tree'))
  const edges = (graph, name) =>
    Object.entries(graph)
      .flatMap(([path, input]) =>
        input.imports.map((r) =>
          JSON.stringify([name(path), r.kind, r.external ? 'external:' + r.path : name(r.path)]),
        ),
      )
      .sort()
  const connections = edges(original, view)
  assert.deepEqual(Object.keys(emitted).sort(), Object.keys(original).map(view).sort())
  assert.deepEqual(
    edges(emitted, (p) => p),
    connections,
    'Module graph changed on emit',
  )
  const other = [...written]
    .map((x) => relative(root, x))
    .filter((x) => !records[x + '.mjs'])
    .sort()
  const summary = {
    revision: head,
    entrypoints,
    modules: Object.keys(records).length,
    edges: connections.length,
    sourceOnly: other,
  }
  put(
    'modules.json',
    JSON.stringify(
      { ...summary, records, connections: connections.map((row) => JSON.parse(row)) },
      null,
      2,
    ),
  )
  console.log(
    'Matched',
    summary.modules,
    'runtime modules and',
    summary.edges,
    'dependencies.',
    other.length,
    'other inputs retained in sources/.',
  )
  return { ...policy, entrypoints }
}
