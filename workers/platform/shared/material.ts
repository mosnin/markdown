// Keep evidence and expectations unambiguous *before* crossing a JSON
// transport. JSON.parse alone discards earlier occurrences of a key, and
// rounds numeric literals. This validation also runs in the browser and CLI.
export const jsonAdvice =
  'Use unique JSON keys, valid Unicode and finite numbers. Quote exact decimals and large integers.'
export class MaterialError extends Error {
  constructor() {
    super(jsonAdvice)
  }
}

function decimal(raw: string) {
  const [mantissa, exponent] = raw.toLowerCase().split('e')
  const [whole, frac = ''] = mantissa!.replace(/^-/, '').split('.')
  const digits = (whole! + frac).replace(/^0+/, '')
  if (!digits) return '0'
  let n = digits.length
  while (digits[n - 1] === '0') n--
  return (
    (raw.startsWith('-') ? '-' : '') +
    digits.slice(0, n) +
    'e' +
    (Number(exponent ?? 0) - frac.length + (digits.length - n))
  )
}

function endOfString(text: string, pos: number) {
  // Native parsing already checked the grammar. Skip escaped quotes even
  // inside long strings without recursive matching or interpreting the data.
  while (pos < text.length) {
    const next = text.indexOf('"', pos)
    if (next < 0) break
    let i = next
    while (i > pos && text[i - 1] === '\\') i--
    if ((next - i) % 2 === 0) return next + 1
    pos = next + 1
  }
  throw new MaterialError()
}

export function parseMaterial(text: string) {
  const value = JSON.parse(text)
  // Every colon outside a string is one object member in valid JSON.
  // A duplicate (including escaped spellings) strictly reduces the total
  // number of own keys in the parsed tree, even if it hid an entire object.
  const tokens = /[":]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g
  let members = 0,
    match
  while ((match = tokens.exec(text))) {
    const token = match[0]
    if (token === '"') tokens.lastIndex = endOfString(text, tokens.lastIndex)
    else if (token === ':') members++
    else {
      const number = Number(token)
      if (!Number.isFinite(number) || Object.is(number, -0)) throw new MaterialError()
      const normalized = String(number)
      if (normalized !== token && decimal(normalized) !== decimal(token)) throw new MaterialError()
    }
  }
  const invalid = /[\ud800-\udfff]/u
  function visit(item: unknown, depth: number) {
    if (depth > 64) throw new MaterialError()
    if (typeof item === 'string' && invalid.test(item)) throw new MaterialError()
    if (!item || typeof item !== 'object') return
    if (Array.isArray(item)) {
      for (const child of item) visit(child, depth + 1)
    } else {
      const row = item as Record<string, unknown>
      for (const key of Object.keys(row)) {
        if (invalid.test(key)) throw new MaterialError()
        members--
        visit(row[key], depth + 1)
      }
    }
  }
  visit(value, 0)
  if (members !== 0) throw new MaterialError()
  return value
}
