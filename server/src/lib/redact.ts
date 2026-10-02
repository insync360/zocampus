// Masks personal data before it leaves the process (logs, Sentry). Two layers:
// 1. Keys: a field whose name says it holds personal data (phone, email, name, guardianName, password, ...) is
//    replaced whole, whatever its value.
// 2. Free text: any other string has Indian mobile numbers and email addresses masked, because they turn up in
//    error messages and notes.
// It over-masks on purpose: a masked id costs a little debugging, a leaked phone number costs a parent's privacy.

export const REDACTED = '[redacted]'

// +91 98765 43210, +91-9876543210, 919876543210, 09876543210, 98765-43210, 9876543210. Indian mobiles start 6–9.
// Not preceded or followed by a word character, so longer numbers and ids are not cut into.
const MOBILE = /(?<![\w+])(?:(?:\+|00)?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\w)/g
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g

export function redactText(text: string): string {
  return text.replace(EMAIL, '[email]').replace(MOBILE, '[phone]')
}

// Keys are compared lowercased with _ and - removed: guardian_name, guardianName and Guardian-Name are one key.
const SENSITIVE_EXACT = new Set([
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
