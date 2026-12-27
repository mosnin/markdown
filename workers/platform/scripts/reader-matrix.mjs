// Local product review. Test the real downloadable bytes without a browser
// identity, network or external assets. Only metadata counts go to stdout.
import { readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'
import { strict as assert } from 'node:assert'
import { blueprint } from './blueprint.mjs'
import { tsImport } from 'tsx/esm/api'
const { sourceLink } = await tsImport('../ui/map-model.ts', import.meta.url)
const d = await blueprint()
const html = readFileSync('generated/site/poggle-blueprint.bin', 'utf8')
const data = JSON.parse(html.match(/<script type="application\/json" id="inventory">([^]*?)<\/script>/)[1])
assert.deepEqual(d, data)
const targets = Object.entries({
  paths: d.paths.map((p) => [p.id, p.title]),
  capabilities: Object.values(d.records).map((r) => [r.id, r.title]),
  components: Object.entries(d.nodes).map(([key, v]) => [key, v.name]),
  evidence: Object.entries(d.facts).map(([key, v]) => [key, v.title]),
  operations: Object.values(d.operations).map((v) => [v.anchor, v.operation]),
}).flatMap(([tab, items]) => items.map(([k, t]) => ['#tab=' + tab + '&root=' + k, t]))
const revisions = new Set()
const files = new Set()
for (const r of Object.values(d.operations)) {
  if (!/^[0-9a-f]{40}$/.test(r.revision)) continue
  assert(!/[\r\n]/.test(r.reference))
  revisions.add(r.revision)
  files.add(r.revision + ':' + r.reference)
}
for (const r of Object.values(d.records)) files.add(d.source + ':' + r.source)
for (const f of Object.values(d.facts)) {
  if (!sourceLink(f.revision, f.reference)) continue
  revisions.add(f.revision)
  files.add(f.revision + ':' + f.reference)
}
if (process.argv.includes('--sources')) {
  for (const revision of revisions) execFileSync('git', ['merge-base', '--is-ancestor', revision, 'HEAD'])
  const types = execFileSync('git', ['cat-file', '--batch-check=%(objecttype)'], {
    input: [...files].join('\n') + '\n',
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
  assert.equal(types.length, files.size)
  assert.deepEqual(
    types.filter((t) => t !== 'blob'),
    [],
  )
}
const chrome = process.env.CHROME_BIN || ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync)
const browser = await chromium.launch({ executablePath: chrome, headless: true })
const requests = [],
  errors = []
async function exercise(width, colorScheme) {
  const context = await browser.newContext({
    offline: true,
    viewport: { width, height: 850 },
    colorScheme,
    reducedMotion: 'reduce',
  })
  context.on('request', () => requests.push(width))
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 100)))
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 100))
  })
  await page.setContent(html)
  await page.locator('.pm-body h2').waitFor({ timeout: 6000 })
  const r = await page.evaluate(async (records) => {
    const all = new Set(records.map(([hash]) => hash))
    const links = new Set(),
      external = new Set()
    let clicks = 0,
      steps = 0
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    for (const [hash, title] of records) {
      location.hash = hash
      const expected = hash.slice(1)
      const normalized = (s) => s.trim().replace(/\s+/g, ' ')
      for (let n = 0; n < 30; n++) {
        await frame()
        if (
          normalized(document.querySelector('.pm-body h2')?.textContent ?? '') === normalized(title) &&
          document.querySelector('.pm-nav [aria-current]')?.getAttribute('href') === hash
        )
          break
        if (n === 29) throw Error('Selection mismatch at ' + hash)
      }
      for (const summary of document.querySelectorAll('.pm-body details')) {
        summary.open = true
        steps++
      }
      for (const a of document.querySelectorAll('.pm-body a')) {
        const url = a.getAttribute('href')
        if (url.startsWith('#')) {
          if (!all.has(url)) throw Error('Unknown record ' + url + ' at ' + expected)
          links.add(url)
          clicks++
        } else {
          const link = new URL(url)
          if (
            link.protocol !== 'https:' ||
            !['poggle.admetos.si', 'docs.admetos.si', 'github.com'].includes(link.hostname) ||
            a.target !== '_blank' ||
            !a.rel.includes('noreferrer')
          )
            throw Error('Unexpected destination for ' + expected)
          external.add(url)
        }
      }
      for (const item of [
        document.body,
        ...document.querySelectorAll(
          '.pm-layout,.pm-switch,.pm-reader,.pm-body,.pm-pairs,.pm-work,.pm-review,.pm-tabs,.pm-section,.pm-step,.pm-related',
        ),
      ]) {
        if (item.scrollWidth > item.clientWidth + 2)
          throw Error('Overflow ' + widthOf(item) + ' at ' + expected)
      }
    }
    function widthOf(el) {
      return [el.className, el.scrollWidth, el.clientWidth].join(' ')
    }
    return {
      records: all.size,
      links: clicks,
      targets: links.size,
      external: external.size,
      expanded: steps,
    }
  }, targets)
  await context.close()
  return { width, colorScheme, ...r }
}
try {
  const checks = await Promise.all(
    [
      [1440, 'dark'],
      [1024, 'light'],
      [375, 'dark'],
      [320, 'light'],
    ].map((args) => exercise(...args)),
  )
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify(
      {
        revision: d.revision,
        source: d.source,
        files: process.argv.includes('--sources') ? files.size : null,
        checks,
        networkRequests: requests.length,
        errors: errors.length,
      },
      null,
      2,
    ),
  )
} finally {
  await browser.close()
}
