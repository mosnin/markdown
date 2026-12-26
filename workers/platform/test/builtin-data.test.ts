import { strict as assert } from 'node:assert'
import test from 'node:test'
import { computeBuiltin, InputProblem, readExactDocument, type Builtin } from '../shared/builtin'

const source = (body: string, id = '1') => ({ id, version: 1, digest: 'b'.repeat(64), body })
const compute = (options: Pick<Builtin, 'kind'> & Partial<Builtin>, ...docs: unknown[]) =>
  computeBuiltin(
    { v: 1, input: 'sources', ...options },
    { documents: docs.map((b, i) => source(JSON.stringify(b), String(i))), results: [] },
  )
const invalid = (code: string) => (e: unknown) => e instanceof InputProblem && e.code === code
test('exact source reader rejects rounded numbers, duplicate keys, truncation, trailing data, invalid strings and excess depth', () => {
  for (const text of [
    '"\\ud800"',
    '{',
    '[,1]',
    '[1,]',
    '[1,,2]',
    '001',
    '-0',
    '01.0',
    'false true',
    '1.00000000000000001',
    '1e0',
    '[] // comment',
    'nulltrue',
    '[{"v":0,"\\u0076":3}]',
    '9007199254740993',
    '{"x":[1,2]}]',
    '['.repeat(20) + '0' + ']'.repeat(20),
    '{"a":1,"a":1}',
    '{"a":1,"a":{}}',
  ])
    assert.throws(() => readExactDocument(text), InputProblem, text)
  for (const doc of [
    null,
    0,
    '🚀',
    true,
    false,
    {},
    ['quote"\\\\', -336, 6, { empty: null }],
    { key: '\\', other: '20.2' },
  ]) {
    assert.equal(
      JSON.stringify(readExactDocument(' \n' + JSON.stringify(doc) + '\r\n')),
      JSON.stringify(doc),
    )
  }
  assert.equal((readExactDocument('{"__proto__":4}') as any).__proto__, 4)
  assert.throws(() => compute({ kind: 'select', path: '/toString' }, {}), invalid('missing_field'))
  assert.throws(() => compute({ kind: 'select', path: '/length' }, [2]), invalid('missing_field'))
  assert.throws(() => compute({ kind: 'select', path: '/01' }, [2, 4]), invalid('missing_field'))
  assert.equal(compute({ kind: 'select', path: '/a~1b/~0/0' }, { 'a/b': { '~': [42] } }).output, 42)
})
test('reconcile by key, reject ambiguous cardinality and discriminate integer from string IDs', () => {
  const matching: Partial<Builtin> & Pick<Builtin, 'kind'> = {
    kind: 'reconcile',
    path: '/data',
    field: '/id',
  }
  const make = (...keys: unknown[]) => ({ data: keys.map((id) => ({ id })) })
  assert.deepEqual(compute(matching, make(1, '1', 2), make(2, '1', 1)), {
    output: 3,
    examined: 6,
    selected: 6,
  })
  for (const [bad, code] of [
    [make(3, 4), 'key_mismatch'],
    [make(1), 'key_mismatch'],
    [make('1', '2'), 'key_mismatch'],
    [make(2, 1, 1), 'duplicate_key'],
    [make(null, 2), 'invalid_key'],
    [make('', 1), 'invalid_key'],
  ] as const)
    assert.throws(() => compute(matching, make(1, 2), bad), invalid(code))
  assert.throws(() => compute(matching, make(), make()), invalid('key_mismatch'))
})
test('pool only selected rows, require consistent shape and exact integer sums regardless of order', () => {
  const rows = [
    { valid: true, n: 23 },
    { valid: false, n: 101 },
    { valid: true, n: 19 },
  ]
  const filter = { path: '/valid', equals: true }
  for (const [kind, value] of [
    ['count', 2],
    ['sum', 42],
    ['min', 19],
    ['max', 23],
  ] as const) {
    assert.deepEqual(compute({ kind, where: filter, field: '/n' }, rows), {
      output: value,
      examined: 3,
      selected: 2,
    })
  }
  assert.throws(() => compute({ kind: 'sum', where: filter }, [{ x: 1 }]), invalid('missing_field'))
  assert.throws(() => compute({ kind: 'sum' }, [1, '3']), invalid('unsafe_integer'))
  assert.throws(() => compute({ kind: 'sum' }, []), invalid('empty_rows'))
  const max = Number.MAX_SAFE_INTEGER
  assert.equal(compute({ kind: 'sum' }, [max, 3, -3]).output, max)
  assert.throws(() => compute({ kind: 'sum' }, [max, 1]), invalid('overflow'))
  assert.equal(compute({ kind: 'agree' }, false, false).output, false)
  assert.throws(() => compute({ kind: 'agree' }, '42', 42), invalid('disagreement'))
  assert.equal(
    computeBuiltin(
      { kind: 'sum', v: 1, input: 'results' },
      {
        documents: [],
        results: [
          { id: '1', output: 25 },
          { id: '2', output: 17 },
        ],
      },
    ).output,
    42,
  )
  assert.throws(
    () =>
      computeBuiltin(
        { kind: 'sum', v: 1, input: 'results' },
        { documents: [], results: [{ id: '1', output: [1.1, 2] }] },
      ),
    invalid('unsafe_integer'),
  )
  assert.throws(() => compute({ kind: 'count' }, Array(20001).fill(1)), invalid('input_size'))
})
test('passage citations pin deterministic UTF-16 windows and preserve unicode and per-line whitespace', () => {
  const body =
    'x'.repeat(639) + '🚀\n  A total is mentioned here.\r\n   🧭 The green total is 42.  \r\n total green\n'
  const docs = [source(body)]
  const rule: Builtin = { kind: 'passages', v: 1, input: 'sources', query: 'green total', limit: 2 }
  const r = computeBuiltin(rule, { documents: docs, results: [] })
  assert.equal(r.selected, 2)
  const { passages } = r.output as { passages: Array<any> }
  assert.equal(passages[0]!.quote, '🧭 The green total is 42.')
  assert.equal(passages[0]!.start, body.indexOf('🧭'))
  for (const p of passages) assert.equal(body.slice(p.start, p.end), p.quote)
  assert.throws(
    () => computeBuiltin({ ...rule, query: 'missing text' }, { documents: docs, results: [] }),
    invalid('no_passage'),
  )
})
