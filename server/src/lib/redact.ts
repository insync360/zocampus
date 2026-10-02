// Masks personal data before it leaves the process (logs, Sentry). Two layers:
// 1. Keys: a field whose name says it holds personal data (phone, email, name, guardianName, password, ...) is
//    replaced whole, whatever its value.
// 2. Free text: any other string has Indian mobile numbers and email addresses masked, because they turn up in
//    error messages and notes.
// It over-masks on purpose: a masked id costs a little debugging, a leaked phone number costs a parent's privacy.

export const REDACTED = '[redacted]'

// Text longer than this is cut before masking: the patterns below then run in bounded time, so a huge string in a
// log line or an error message can't stall the event loop.
const MAX_TEXT = 8 * 1024

// +91 98765 43210, +91-9876543210, 919876543210, 09876543210, 98765-43210, 9876543210. Indian mobiles start 6-9.
// Not preceded or followed by a word character, so longer numbers and ids are not cut into.
const MOBILE = /(?<![\w+])(?:(?:\+|00)?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\w)/g
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g
// Aadhaar: 12 digits starting 2-9, together or as 4-4-4 with spaces or hyphens (mixed too). Not inside a UUID or
// another hyphenated id, but caught after an underscore (aadhaar_2345 6789 0123).
const AADHAAR = /(?<![A-Za-z0-9+-])[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?![A-Za-z0-9-])/g
// Values Postgres echoes in error messages. Constraint errors: Key (cols)=(values) ..., where the columns may be
// expressions such as lower(email) and the values may hold parentheses, so everything from ")=(" to the known
// ending (or the end of the line) goes.
const PG_KEY_VALUES =
  /(Key \([^\n]{0,512}?\)=)\([^\n]*?\)(?= already exists| conflicts with| is not present| is still referenced)/g
const PG_KEY_VALUES_REST = /(Key \([^\n]{0,512}?\)=)\((?!\[redacted\]\))[^\n]*/g
// Rejected input: invalid input syntax for type uuid: "...", for enum x: "...", malformed array literal: "...",
// date/time field value out of range: "...". Postgres doesn't escape quotes inside, so mask to the end of the line.
const PG_INPUT_VALUE =
  /((?:for (?:type|enum) [\w." ]{1,63}?|literal|out of range|invalid input syntax|invalid input value)): "[^\n]*/g
const PG_RANGE_VALUE = /value "[^\n]{0,1024}?" is out of range/g

export function redactText(input: string): string {
  const text = input.length > MAX_TEXT ? `${input.slice(0, MAX_TEXT)}...[truncated]` : input
  return text
    .replace(EMAIL, '[email]')
    .replace(MOBILE, '[phone]')
    .replace(AADHAAR, '[aadhaar]')
    .replace(PG_KEY_VALUES, '$1([redacted])')
    .replace(PG_KEY_VALUES_REST, '$1([redacted])')
    .replace(PG_INPUT_VALUE, '$1: "[redacted]"')
    .replace(PG_RANGE_VALUE, 'value "[redacted]" is out of range')
}

// Keys are compared lowercased with _ and - removed: guardian_name, guardianName and Guardian-Name are one key.
const SENSITIVE_EXACT = new Set([
  // Whole request or query payloads: too varied to mask field by field.
  'body',
  'payload',
  'query',
  'params',
  'headers',
  'otp',
  'authorization',
  'cookie',
  'setcookie',
  'dob',
  'dateofbirth',
  'apikey',
  'xapikey',
])
const SENSITIVE_PARTS = ['phone', 'mobile', 'email', 'password', 'passwd', 'secret', 'aadhaar']
const SENSITIVE_SUFFIXES = ['name', 'token', 'address']
// Keys ending in "name" or "address" that name a thing rather than a person or a place someone lives.
const HARMLESS = new Set([
  'hostname',
  'servername',
  'filename',
  'pathname',
  'queuename',
  'jobname',
  'tablename',
  'schemaname',
  'constraintname',
  'columnname',
  'eventname',
  'routename',
  'classname',
  'sectionname',
  'subjectname',
  'modulename',
  'schoolname',
  'appname',
  'servicename',
  'errorname',
  'typename',
  'ipaddress',
  'remoteaddress',
])

export function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[_-]/g, '')
  if (HARMLESS.has(k)) return false
  if (SENSITIVE_EXACT.has(k)) return true
  if (SENSITIVE_PARTS.some((part) => k.includes(part))) return true
  return SENSITIVE_SUFFIXES.some((suffix) => k.endsWith(suffix))
}

// Error properties that carry the data a query was run with: Drizzle's DrizzleQueryError has `params`, and pg's
// DatabaseError has `detail` ("Key (full_name)=(Ravi Kumar) already exists") and `where`. Names can't be pattern-
// matched, so these are dropped whole.
const ERROR_DATA_KEYS = new Set(['params', 'parameters', 'detail', 'where', 'values'])

/** Error text: masks phones and emails, and cuts the "params: ..." line Drizzle appends to failed-query messages. */
export function redactErrorText(text: string): string {
  // Up to the stack frames (which follow the message in `stack`), or the end.
  return redactText(text.replace(/\nparams: [\s\S]*?(?=\n {4}at |$)/g, '\nparams: [redacted]'))
}

/** A masked deep copy of `value`. Errors become { type, message, stack }; Dates become ISO strings. */
export function redact(value: unknown): unknown {
  return walk(value, new WeakSet())
}

function walk(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactErrorText(value) // any string may be an error message (Sentry's exception.value)
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Date) return value.toISOString()
  if (seen.has(value)) return '[circular]'
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map((item) => walk(item, seen))
    if (value instanceof Error) {
      const out: Record<string, unknown> = {
        type: value.constructor?.name || value.name,
        message: redactErrorText(value.message),
      }
      if (value.stack) out.stack = redactErrorText(value.stack)
      for (const [key, inner] of Object.entries(value)) {
        out[key] = isSensitiveKey(key) || ERROR_DATA_KEYS.has(key) ? REDACTED : walk(inner, seen)
      }
      // `cause` is non-enumerable; database errors are usually wrapped, so follow it.
      if (value.cause !== undefined) out.cause = walk(value.cause, seen)
      return out
    }
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value)) {
      out[key] = isSensitiveKey(key) ? REDACTED : walk(inner, seen)
    }
    return out
  } finally {
    seen.delete(value)
  }
}
