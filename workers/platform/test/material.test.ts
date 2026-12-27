import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMaterial, MaterialError } from '../shared/material'
import { readBody } from '../src/http'

test('preserve the meaning of quoted material, escaped fields and ordinary decimal notation', () => {
  const rows = Array.from({ length: 10000 }, (_, i) => ({
    ['cost::\\""+3e9/🧠' + i]: (i - 100) * 10 ** ((i % 120) - 60),
    value: ['a "quoted" amount:42.000000000000001', '\\', ':', '\n', null, true],
  }))
  const wire = JSON.stringify(rows)
  assert.equal(JSON.stringify(parseMaterial(wire)), wire)
  for (const raw of [
    '1.000',
    '0e-99',
    '-42e-1',
    '9.20000e+03',
    '51.250',
    '1.2e-7',
    '0.0000002',
    '1000.000001',
    '1.7976931348623157e+308',
  ])
    assert.equal(parseMaterial(raw), Number(raw))
  assert.deepEqual(parseMaterial('{"cost":1,"row":{"cost":2},"rows":[{"cost":3}]}'), {
    cost: 1,
    row: { cost: 2 },
    rows: [{ cost: 3 }],
  })
})

test('decisions and expectations cannot discard fields or silently change a stated number', async () => {
  for (const doc of [
    '{"x":0,"x":1}',
    '{"row":{"x":{"a":3},"\\u0078":2}}',
    '{"x":-0}',
    '{"x":9007199254740993}',
    '{"x":42.000000000000001}',
    '{"x":1e400}',
    '{"x":-1e-900}',
    '{"x":"\\ud800"}',
    '{"\\udfff":"text"}',
  ]) {
    assert.throws(() => parseMaterial(doc), MaterialError)
    const request = new Request('https://poggle.admetos.si/api/v1/command', {
      headers: { 'content-type': 'application/json' },
      method: 'POST',
      body: doc,
    })
    await assert.rejects(readBody(request), { code: 'invalid_json' })
  }
})
