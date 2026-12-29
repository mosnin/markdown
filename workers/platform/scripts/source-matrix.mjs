// Local network fixtures. The oracle answers each relationship separately.
// Share pages in the kit and compare every answer, including missing and
// interrupted walks. Never collect raw records in the exported trial.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gateway } from '../test/product-fixtures.mjs'
import { AdmetosSources, sourceSummary } from '../sdk/products.mjs'
import { createRequire } from 'node:module'

const rounds = Number(process.argv[2] ?? 32),
  folder = process.argv[3]
assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 8192)
let state = 70139
function next(n) {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0
  return Math.floor((n * state) / 4294967296)
}
const directions = ['incoming', 'outgoing']
const relations = ['about', 'mentions', 'from', 'part_of', 'same_as']
const on = '2026-12-29'
const stats = {
  synthetic: true,
  seed: state,
  batches: 0,
  decisions: 0,
  normal: 0,
  interrupted: 0,
  independentPages: 0,
  pages: 0,
  excess: 0,
  disagreements: 0,
  evidence: 0,
  maxSummary: 0,
}
let encode
try {
  encode = createRequire(import.meta.url)('gpt-tokenizer/encoding/o200k_base').encode
} catch {}
const csv = ['unit_id,assigned_on,arm,segment,disagreement,excess,read_bp']
const target = (i) => 'urn:admetos:operate:task:target' + i
// Visibility for a single check, without constructing a shared page.
function expected(view, other, relation, cap) {
  const last = Math.min(view.end, cap)
  for (let page = 1; page <= last; page++) {
    if (page === view.interrupt) return { pages: page, status: view.fault }
    const entry = view.members.get(other)
    if (entry?.page === page && entry.relation === relation) return { pages: page, status: 'match' }
  }
  return { pages: last, status: cap < view.end ? 'read_incomplete' : 'read_missing' }
}
async function batch(i) {
  const roots = [1, 2, 4, 8, 16, 32, 64][i % 7]
  const count = [64, 128, 256, 256][Math.floor(i / 7) % 4]
  const mode = next(5) === 0 ? 'interrupted' : 'normal'
  const lists = new Map(),
    requests = new Map()
  const rows = [],
    oracle = []
  let independent = 0
  for (let r = 0; r < roots; r++)
    for (const direction of directions) {
      const path = r + '/' + direction
      const end = 1 + next(6),
        members = new Map()
      const fault = ['read_identity', 'read_response', 'read_unavailable', 'read_response'][next(4)]
      const interrupt = mode === 'interrupted' ? 1 + next(Math.min(end, 4)) : 0
      for (let t = 0; t < 20; t++)
        members.set(target(t), { relation: relations[next(relations.length)], page: 1 + next(end) })
      lists.set(path, { end, members, fault, interrupt })
    }
  for (let n = 0; n < count; n++) {
    const root = next(roots),
      direction = directions[next(2)]
    const urn = 'urn:admetos:operate:task:root' + root
    const view = lists.get(root + '/' + direction)
    const other = target(next(24))
    const relation = (next(3) && view.members.get(other)?.relation) || relations[next(relations.length)]
    const pages = 1 + next(4),
      key = 'test_' + n
    rows.push({ key, via: 'link', urn, other, relation, direction, pages })
    const actual = expected(view, other, relation, pages)
    independent += actual.pages
    oracle.push(actual.status)
  }
  const { params } = gateway()
  let received = 0
  const fetch = async (url, init) => {
    const message = JSON.parse(init.body)
    if (message.params?.name !== 'admetos_related') return params.fetch(url, init)
    const { urn, direction, cursor, limit } = message.params.arguments
    assert.equal(limit, 25)
    const path = urn.split('root')[1] + '/' + direction
    const view = lists.get(path)
    const page = 1 + (requests.get(path) || 0)
    const token = (n) => direction.charAt(0) + '.page' + n
    assert.equal(cursor, page === 1 ? undefined : token(page))
    requests.set(path, page)
    received++
    const items = []
    for (const [urn, m] of view.members)
      if (m.page === page) items.push({ urn, rel: m.relation, title: 'Fixture only' })
    const data = { urn, [direction]: items }
    if (page < view.end) data.next = { [direction]: token(page + 1) }
    if (page === view.interrupt) {
      if (view.fault === 'read_unavailable') return new Response(null, { status: 503 })
      if (view.fault === 'read_identity') data.urn = urn + 'x'
      if (view.fault === 'read_response') data[direction] = [{}]
    }
    return Response.json({ jsonrpc: '2.0', id: message.id, result: { structuredContent: data } })
  }
  const host = new AdmetosSources({ ...params, checks: rows, parallel: 8, fetch })
  const names = rows.map((r) => r.key)
  const initial = host.remaining
  const quote = host.quote(names)
  const review = await host.inspect(names)
  assert.equal(review.maxReads, quote.maxReads)
  assert.equal(review.supported, true)
  assert.equal(received, 0)
  assert.equal(host.remaining, initial)
  const result = await host.check(names)
  assert.equal(host.remaining, initial - quote.maxReads)
  assert.ok(received <= quote.maxReads)
  assert.equal(result.length, count)
  let disagreements = 0
  for (const [j, item] of result.entries()) {
    if (item.key !== names[j] || (item.reason ?? item.status) !== oracle[j]) disagreements++
    if (item.status === 'match') {
      assert.match(item.digest, /^[0-9a-f]{64}$/)
      stats.evidence++
    } else assert.equal(item.status, 'unknown')
  }
  const summary = sourceSummary(result)
  const text = JSON.stringify(summary)
  assert.doesNotMatch(text, /urn:|Fixture|test_/)
  stats.maxSummary = Math.max(stats.maxSummary, encode ? encode(text).length : Buffer.byteLength(text))
  const excess = Math.max(0, received - independent)
  const ratio = Math.ceil((received * 10000) / independent)
  csv.push([i + 1, on, 'candidate', mode, disagreements, excess, ratio].join(','))
  stats[mode]++
  stats.batches++
  stats.decisions += count
  stats.independentPages += independent
  stats.pages += received
  stats.disagreements += disagreements
  stats.excess += excess
  assert.equal(disagreements, 0, 'batch ' + i)
  assert.equal(excess, 0, 'batch ' + i)
}
const start = performance.now()
for (let i = 0; i < rounds; i++) {
  await batch(i)
  if ((i + 1) % 512 === 0) console.error(i + 1, stats.decisions)
}
console.log(
  JSON.stringify({
    ...stats,
    unit: encode ? 'o200k_base' : 'bytes',
    elapsedMs: Math.round(performance.now() - start),
  }),
)
if (folder) {
  await mkdir(folder, { recursive: true })
  const decision = {
    schema: 'data.decision.v1',
    product: 'poggle',
    owner: 'Poggle integrations',
    question:
      'Can the shared walk cut the mean page fraction to at most half while preserving every verdict?',
    candidate: 'Send the checked host for review',
    fallback: 'Keep independent walks and investigate',
    assumptions: [
      'Synthetic, fixed views within a batch.',
      'The baseline walks every relation by itself.',
      'Page counts exclude discovery and project access checks.',
    ],
    basis: 'synthetic',
    design: 'census',
    source: {
      file: 'requests.csv',
      grain: 'One local relationship batch',
      population: 'The complete seeded replay',
      generation: 'Count observed page requests and compare each result with the individual oracle',
      expected_units: rounds,
      key_order: 'ascending',
      start: on,
      end: on,
      horizon_days: 0,
      observed_through: on,
      as_of: on,
      max_age_days: 0,
    },
    target_bps: { normal: 8000, interrupted: 2000 },
    mix_shift_bps: 0,
    metrics: [
      {
        column: 'disagreement',
        unit: 'different answers per batch',
        direction: 'lower',
        bounds: [0, 256],
        threshold: 0,
        bias: 0,
        each_segment: true,
      },
      {
        column: 'excess',
        unit: 'extra pages per batch',
        direction: 'lower',
        bounds: [0, 1024],
        threshold: 0,
        bias: 0,
        each_segment: true,
      },
      {
        column: 'read_bp',
        unit: 'basis points of independent reads',
        direction: 'lower',
        bounds: [0, 10000],
        threshold: 5000,
        bias: 0,
        each_segment: true,
      },
    ],
  }
  const campaign = {
    schema: 'data.campaign.v1',
    product: 'poggle',
    decision: 'decision.json',
    scenarios: {
      normal_mix: { mix_shift_bps: 0 },
      more_interruptions: { mix_shift_bps: 0, target_bps: { normal: 6500, interrupted: 3500 } },
    },
    required: ['more_interruptions', 'loss/interrupted'],
    effort: { disagreement: 1, excess: 1, read_bp: 1 },
  }
  for (const [name, body] of Object.entries({
    'requests.csv': csv.join('\n') + '\n',
    'decision.json': JSON.stringify(decision, null, 2),
    'campaign.json': JSON.stringify(campaign, null, 2),
  }))
    await writeFile(join(folder, name), body, { flag: 'wx' })
}
