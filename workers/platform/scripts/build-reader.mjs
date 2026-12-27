import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { build } from 'esbuild'
import { blueprint } from './blueprint.mjs'
const pin = (s) => createHash('sha256').update(s).digest('base64')

export async function buildReader(staging) {
  const map = await blueprint()
  for (const name of Object.keys(map.skills)) {
    const source = await readFile('../../skills/' + name + '/SKILL.md')
    assert.ok(source.equals(await readFile(join(staging, 'skills', name, 'SKILL.md'))))
  }
  const data = JSON.stringify(map)
  // Local copies have no external scripts, fetches, fonts, paths or credentials.
  // The only navigation off the file is an explicit click on an operator link.
  const { outputFiles } = await build({
    entryPoints: ['ui/offline.tsx'],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022', 'safari16'],
    charset: 'utf8',
    jsx: 'automatic',
    minify: true,
    legalComments: 'inline',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  assert.equal(outputFiles.length, 1)
  const js = outputFiles[0].text
  const style = await readFile('ui/style.css', 'utf8')
  const tokens = style.slice(style.indexOf(':root {'), style.indexOf(":root[data-accent='green']"))
  assert.ok(tokens.includes('--text:') && !tokens.includes('url('))
  const css = [
    tokens,
    await readFile('ui/offline.css', 'utf8'),
    await readFile('ui/map-reader.css', 'utf8'),
  ].join('\n')
  assert.doesNotMatch(css, /<\/style|@import|url\(/i)
  assert.doesNotMatch(js, /<\/script/i)
  const csp =
    "default-src 'none'; script-src 'sha256-" +
    pin(js) +
    "'; style-src 'sha256-" +
    pin(css) +
    "'; img-src data:; base-uri 'none'; form-action 'none'; object-src 'none'"
  const html = `<!doctype html>
<html lang="en" data-theme="system"><head>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,"><title>Poggle product map · Revision ${map.revision}</title>
<style>${css}</style></head>
<body><div id="map"><h1>Poggle product map</h1><p>This copy needs a browser that supports JavaScript. It works without an internet connection.</p></div>
<script type="application/json" id="inventory">${data.replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')}</script>
<script>${js}</script></body></html>`
  const bytes = Buffer.byteLength(html)
  assert.ok(bytes < 1024 * 1024, 'Keep the offline reader under 1 MiB')
  await writeFile(join(staging, 'poggle-blueprint.bin'), html)
  await writeFile(join(staging, 'poggle-blueprint.json'), data)
  return { revision: map.revision, paths: map.paths.length, bytes }
}
