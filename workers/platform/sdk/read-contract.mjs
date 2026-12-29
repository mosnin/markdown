// Validate the small subset used by the reviewed Admetos read profiles. Never
// evaluate a regular expression or resolve a reference supplied by a service.
// New restrictions need an adapter review, not an attempted record lookup.
const knownFormats = new Map([
  ['^sw_[0-9a-f]{40}$', /^sw_[0-9a-f]{40}$/],
  [
    '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/,
  ],
])
const annotations = ['description', 'title', 'examples', 'default', 'deprecated', '$comment']
const root = new Set([...annotations, 'type', '$schema', 'properties', 'required', 'additionalProperties'])
const field = new Set([
  ...annotations,
  'type',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'enum',
  'const',
  'pattern',
  'format',
])
const known = (v, allow) =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((key) => allow.has(key))

function accepts(value, rule) {
  if (!known(rule, field)) return false
  if (rule.type !== typeof value && !(rule.type === 'integer' && Number.isSafeInteger(value))) return false
  if (Object.hasOwn(rule, 'const') && rule.const !== value) return false
  if (rule.enum !== undefined && !(Array.isArray(rule.enum) && rule.enum.includes(value))) return false
  if (
    rule.format !== undefined &&
    !(
      rule.format === 'uuid' &&
      typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
    )
  )
    return false
  if (
    rule.pattern !== undefined &&
    !(typeof value === 'string' && knownFormats.get(rule.pattern)?.test(value))
  )
    return false
  if (
    rule.minLength !== undefined &&
    !(
      typeof value === 'string' &&
      Number.isSafeInteger(rule.minLength) &&
      rule.minLength >= 0 &&
      value.length >= rule.minLength
    )
  )
    return false
  if (
    rule.maxLength !== undefined &&
    !(typeof value === 'string' && Number.isSafeInteger(rule.maxLength) && value.length <= rule.maxLength)
  )
    return false
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) {
    if (rule[key] === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(rule[key])) return false
    if (
      (key === 'minimum' && value < rule[key]) ||
      (key === 'maximum' && value > rule[key]) ||
      (key === 'exclusiveMinimum' && value <= rule[key]) ||
      (key === 'exclusiveMaximum' && value >= rule[key])
    )
      return false
  }
  return true
}
export function supportsRequest(schema, args) {
  if (!known(schema, root) || schema.type !== 'object') return false
  const { properties, required = [] } = schema
  return (
    !!properties &&
    typeof properties === 'object' &&
    !Array.isArray(properties) &&
    Array.isArray(required) &&
    required.every((k) => typeof k === 'string' && Object.hasOwn(args, k)) &&
    Object.entries(args).every(([k, v]) => Object.hasOwn(properties, k) && accepts(v, properties[k]))
  )
}
