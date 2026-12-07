// supabase/functions/_shared/api-core/validate.ts
// Runtime enforcement of each capability's advertised input schema (the same object MCP clients see
// as `inputSchema`). Strict by design for an AI caller: unknown keys are rejected rather than
// ignored, so a hallucinated or smuggled parameter (e.g. `hourly_rate`) fails loudly with a 422.
import { GateError } from './gate.ts'
import type { JsonSchema, PropSchema } from './types.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/
// Round-trip so impossible dates (2026-02-30, which V8 happily rolls over) are rejected.
const isRealDate = (v: string) =>
  DATE_RE.test(v) && !Number.isNaN(Date.parse(v)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v

const fail = (path: string, why: string): never => {
  throw new GateError('INVALID_ARGS', `Invalid argument "${path}": ${why}`, 422)
}

function checkObject(schema: { properties?: Record<string, PropSchema>; required?: string[] }, value: unknown, path: string) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path || 'arguments', 'expected an object')
  const obj = value as Record<string, unknown>
  const props = schema.properties ?? {}
  for (const key of schema.required ?? []) if (obj[key] === undefined) fail(join(path, key), 'is required')
  for (const [key, v] of Object.entries(obj)) {
    // Own keys only: `key in props` would accept constructor / toString / __proto__ via the prototype.
    if (!Object.hasOwn(props, key)) fail(join(path, key), 'is not a recognized parameter')
    if (v !== undefined) checkValue(props[key], v, join(path, key))
  }
}

const join = (path: string, key: string) => (path ? `${path}.${key}` : key)

function checkValue(s: PropSchema, v: unknown, path: string): void {
  switch (s.type) {
    case 'string': {
      if (typeof v !== 'string') return fail(path, 'expected a string')
      if (s.minLength !== undefined && v.length < s.minLength) fail(path, `must be at least ${s.minLength} characters`)
      if (s.maxLength !== undefined && v.length > s.maxLength) fail(path, `must be at most ${s.maxLength} characters`)
      if (s.enum && !s.enum.includes(v)) fail(path, `must be one of ${s.enum.join(', ')}`)
      if (s.format === 'uuid' && !UUID_RE.test(v)) fail(path, 'expected a UUID')
      if (s.format === 'date' && !isRealDate(v)) fail(path, 'expected a real date (YYYY-MM-DD)')
      if (s.format === 'date-time' && (!DATE_TIME_RE.test(v) || Number.isNaN(Date.parse(v))))
        fail(path, 'expected an ISO 8601 date-time (e.g. 2026-11-15T10:30:00Z)')
      return
    }
    case 'number':
    case 'integer': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return fail(path, 'expected a number')
      if (s.type === 'integer' && !Number.isInteger(v)) fail(path, 'expected a whole number')
      if (s.minimum !== undefined && v < s.minimum) fail(path, `must be at least ${s.minimum}`)
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) fail(path, `must be greater than ${s.exclusiveMinimum}`)
      if (s.maximum !== undefined && v > s.maximum) fail(path, `must be at most ${s.maximum}`)
      return
    }
    case 'boolean':
      if (typeof v !== 'boolean') fail(path, 'expected true or false')
      return
    case 'array': {
      if (!Array.isArray(v)) return fail(path, 'expected a list')
      if (s.minItems !== undefined && v.length < s.minItems) fail(path, `must have at least ${s.minItems} item(s)`)
      if (s.maxItems !== undefined && v.length > s.maxItems) fail(path, `must have at most ${s.maxItems} items`)
      if (s.items) v.forEach((item, i) => checkValue(s.items!, item, `${path}[${i}]`))
      return
    }
    case 'object':
      return checkObject(s, v, path)
    default:
      // A schema keyword this validator doesn't know must fail closed, never pass silently.
      fail(path, 'unsupported schema type')
  }
}

export function validateArgs(schema: JsonSchema, args: Record<string, unknown>): void {
  checkObject(schema, args, '')
}
