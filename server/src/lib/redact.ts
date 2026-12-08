// Masks personal data before it leaves the process (logs, Sentry). Two layers:
// 1. Keys: a field whose name says it holds personal data (phone, email, name, guardianName, password, ...) is
//    replaced whole, whatever its value.
// 2. Free text: any other string has Indian mobile numbers and email addresses masked, because they turn up in
//    error messages and notes.
// It over-masks on purpose: a masked id costs a little debugging, a leaked phone number costs a parent's privacy.

export const REDACTED = '[redacted]'

// Text longer than this is cut before masking, so a huge string in a log line or an error message costs little.
const MAX_TEXT = 8 * 1024

// Every pattern below runs in linear time on any input (tested on adversarial 8 KB strings): each one either has a
// fixed or small bounded length, or starts with a literal and then consumes to the end of the line, so the engine
// never rescans a long stretch from many starting points. Keep it that way: no lazy quantifier followed by an
// anchor that can occur many times, no nested unbounded quantifiers.

// Indian mobiles start 6-9: +91 98765 43210, (+91) 98765-43210, +91.98765.43210, 0091 9876543210, 09876543210,
// 98765.43210, 9876543210. Not preceded or followed by a word character, so longer numbers and ids are not cut into.
const MOBILE = /(?<![\w+])(?:\(?(?:\+|00)?91\)?[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}(?!\w)/g
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g
// Aadhaar: 12 digits starting 2-9, together or as 4-4-4 with spaces, hyphens or dots (mixed too), even glued to
// letters (aadhaar234567890123). Not followed by a digit or a hyphen, which keeps UUIDs and longer numbers intact.
const AADHAAR = /(?<![0-9+])[2-9]\d{3}[\s.-]?\d{4}[\s.-]?\d{4}(?![0-9-])/g
// Values Postgres echoes in error messages. pg's `detail` field is dropped whole (see ERROR_DATA_KEYS); these catch
// the same text when it reaches a message. Constraint errors: "Key (cols)=(values) already exists" and "Failing row
// contains (...)": everything after the opening parenthesis to the end of the line goes.
const PG_KEY = /(Key \()[^\n]*/g
const PG_FAILING_ROW = /(Failing row contains \()[^\n]*/g
// Rejected input: invalid input syntax for type uuid: "...", for enum x: "...", malformed array literal: "...",
// date/time field value out of range: "...". Postgres doesn't escape quotes inside, so mask to the end of the line.
const PG_INPUT_VALUE =
  /((?:for (?:type|enum) [\w." ]{1,63}|literal|out of range|invalid input syntax|invalid input value)): "[^\n]*/g
// value "99999999999" is out of range for type integer (the value never contains a quote).
const PG_RANGE_VALUE = /value "[^"\n]{0,256}" is out of range/g
// Our session, invite, enrolment and ticket tokens: exactly 43 base64url characters (32 random bytes), standing alone
// (Prompt 36). Fixed length, so linear.
const TOKEN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g
// A presigned S3 link's signature (a link in an error message works for minutes after it is logged).
const AMZ_SIGNATURE = /(X-Amz-Signature=)[0-9a-fA-F]{1,128}/g

export function redactText(input: string): string {
  const text = input.length > MAX_TEXT ? `${input.slice(0, MAX_TEXT)}...[truncated]` : input
  return text
    .replace(EMAIL, '[email]')
    .replace(MOBILE, '[phone]')
    .replace(AADHAAR, '[aadhaar]')
    .replace(PG_KEY, '$1[redacted]')
    .replace(PG_FAILING_ROW, '$1[redacted]')
    .replace(PG_INPUT_VALUE, '$1: "[redacted]"')
    .replace(PG_RANGE_VALUE, 'value "[redacted]" is out of range')
    .replace(AMZ_SIGNATURE, '$1[redacted]')
    .replace(TOKEN, '[token]')
}

/** The patterns, for the timing tests. */
export const REDACTION_PATTERNS = {
  MOBILE,
  EMAIL,
  AADHAAR,
  PG_KEY,
  PG_FAILING_ROW,
  PG_INPUT_VALUE,
  PG_RANGE_VALUE,
  TOKEN,
  AMZ_SIGNATURE,
  get DRIZZLE_PARAMS() {
    return DRIZZLE_PARAMS
  },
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
  // Sign-in hand-offs and signed links (Prompt 36): a school-choice ticket, an invite or reset link, a presigned URL.
  'ticket',
  'link',
  'url',
  'signature',
  // Where a family lives: an admissions visit's location fix (Phase 4).
  'lat',
  'lng',
  'lon',
  'latitude',
  'longitude',
  'coords',
  'coordinates',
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
export function redactErrorText(input: string): string {
  const text = input.length > MAX_TEXT ? `${input.slice(0, MAX_TEXT)}...[truncated]` : input
  // Up to the stack frames (which follow the message in `stack`), or the end. Linear: a match always succeeds once
  // started (at worst at the end of the string), so no stretch is rescanned.
  return redactText(text.replace(DRIZZLE_PARAMS, '\nparams: [redacted]'))
}

const DRIZZLE_PARAMS = /\nparams: [\s\S]*?(?=\n {4}at |$)/g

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
