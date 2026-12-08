import { describe, expect, it } from 'vitest'
import { REDACTED, REDACTION_PATTERNS, redact, redactText } from '../lib/redact'
import { fastestMs } from './timing'

describe('secrets in logs (Prompt 36)', () => {
  it('drops tickets, links, URLs and signatures by key', () => {
    expect(
      redact({ ticket: 't', link: 'https://x/#token=y', url: 'https://s3/k?X-Amz-Signature=z', signature: 's' }),
    ).toEqual({ ticket: REDACTED, link: REDACTED, url: REDACTED, signature: REDACTED })
  })

  it('masks our 43-character tokens and S3 signatures in free text, but keeps ids', () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE'
    expect(token).toHaveLength(43)
    expect(redactText(`invite link /invite#token=${token} opened`)).toBe('invite link /invite#token=[token] opened')
    expect(redactText(`GET https://b.s3.amazonaws.com/k?X-Amz-Signature=${'a1'.repeat(32)}&x=1`)).toBe(
      'GET https://b.s3.amazonaws.com/k?X-Amz-Signature=[redacted]&x=1',
    )
    expect(redactText('school 019d4657-0000-7acc-99ce-775e68e7f901')).toBe(
      'school 019d4657-0000-7acc-99ce-775e68e7f901',
    )
    // One character more or less is not our token's shape.
    expect(redactText(`x ${token}A y`)).toBe(`x ${token}A y`)
  })
})

describe('redactText', () => {
  it('masks Indian mobile numbers in their usual spellings', () => {
    for (const phone of [
      '9876543210',
      '+919876543210',
      '+91 98765 43210',
      '+91-9876543210',
      '09876543210',
      '98765-43210',
    ]) {
      expect(redactText(`call ${phone} now`)).toBe('call [phone] now')
    }
  })

  it('leaves numbers that are not mobile numbers alone', () => {
    expect(redactText('receipt AY26-0001 for 125000 paise')).toBe('receipt AY26-0001 for 125000 paise')
    expect(redactText('order 1234567890')).toBe('order 1234567890') // starts with 1: not a mobile number
    expect(redactText('id 019a3b2c-9876-7543-8210-aabbccddeeff')).toBe('id 019a3b2c-9876-7543-8210-aabbccddeeff')
    expect(redactText('ts 1759400000123')).toBe('ts 1759400000123')
  })

  it('masks email addresses', () => {
    expect(redactText('sent to Priya.Sharma+fees@school.edu.in today')).toBe('sent to [email] today')
  })
})

describe('redact', () => {
  it('masks personal fields by name, in any case or spelling', () => {
    expect(
      redact({
        phone: '9876543210',
        mobileNumber: '9876543210',
        email: 'a@b.in',
        name: 'Aarav Sharma',
        guardianName: 'Rakesh Sharma',
        guardian_name: 'Rakesh Sharma',
        first_name: 'Aarav',
        lastName: 'Sharma',
        studentName: 'Aarav',
        fatherName: 'Rakesh',
        motherName: 'Sunita',
        address: '12 MG Road',
        password: 'hunter2',
        otp: '123456',
        token: 'abc',
        authorization: 'Bearer x',
        cookie: 'sid=1',
        status: 'ok',
        count: 3,
      }),
    ).toEqual({
      phone: REDACTED,
      mobileNumber: REDACTED,
      email: REDACTED,
      name: REDACTED,
      guardianName: REDACTED,
      guardian_name: REDACTED,
      first_name: REDACTED,
      lastName: REDACTED,
      studentName: REDACTED,
      fatherName: REDACTED,
      motherName: REDACTED,
      address: REDACTED,
      password: REDACTED,
      otp: REDACTED,
      token: REDACTED,
      authorization: REDACTED,
      cookie: REDACTED,
      status: 'ok',
      count: 3,
    })
  })

  it('keeps ids, codes and other harmless keys that merely contain a personal word', () => {
    expect(redact({ schoolId: 's1', userId: 'u1', requestId: 'r1', code: 'not_found', method: 'GET' })).toEqual({
      schoolId: 's1',
      userId: 'u1',
      requestId: 'r1',
      code: 'not_found',
      method: 'GET',
    })
  })

  it('masks free text in other fields, nested objects and arrays', () => {
    expect(
      redact({
        msg: 'parent 9876543210 wrote from x@y.com',
        nested: { list: [{ note: 'call +91 98765 43210' }, 'mail z@z.org'], guardian: { phone: '9876543210' } },
      }),
    ).toEqual({
      msg: 'parent [phone] wrote from [email]',
      nested: { list: [{ note: 'call [phone]' }, 'mail [email]'], guardian: { phone: REDACTED } },
    })
  })

  it('does not mutate its input', () => {
    const input = { phone: '9876543210', inner: { email: 'a@b.in' } }
    redact(input)
    expect(input).toEqual({ phone: '9876543210', inner: { email: 'a@b.in' } })
  })

  it('handles errors, dates, nulls and cycles', () => {
    const error = new Error('lookup failed for 9876543210')
    const cyclic: Record<string, unknown> = { a: 1 }
    cyclic.self = cyclic
    const out = redact({ error, at: new Date('2026-10-02T00:00:00Z'), none: null, cyclic }) as Record<string, unknown>
    expect((out.error as { message: string }).message).toBe('lookup failed for [phone]')
    expect(out.at).toBe('2026-10-02T00:00:00.000Z')
    expect(out.none).toBeNull()
    expect((out.cyclic as Record<string, unknown>).self).toBe('[circular]')
  })

  it('masks strings passed on their own', () => {
    expect(redact('call 9876543210')).toBe('call [phone]')
  })
})

describe('redact on database errors', () => {
  it("drops a failed query's parameters and a constraint error's detail, following the cause", async () => {
    const { DrizzleQueryError } = await import('drizzle-orm/errors')
    const pgError = Object.assign(new Error('duplicate key value violates unique constraint "students_name_key"'), {
      code: '23505',
      detail: 'Key (full_name)=(Ravi Kumar) already exists.',
      constraint: 'students_name_key',
    })
    const error = new DrizzleQueryError(
      'insert into "students" ("full_name", "phone") values ($1, $2)',
      ['Ravi Kumar', '9876543210'],
      pgError,
    )
    const out = redact({ err: error }) as { err: Record<string, unknown> }
    const text = JSON.stringify(out)
    expect(text).not.toContain('Ravi')
    expect(text).not.toContain('9876543210')
    expect(out.err.type).toBe('DrizzleQueryError')
    expect(out.err.message).toBe(
      'Failed query: insert into "students" ("full_name", "phone") values ($1, $2)\nparams: [redacted]',
    )
    expect(out.err.params).toBe(REDACTED)
    expect(out.err.cause).toMatchObject({ code: '23505', detail: REDACTED, constraint: 'students_name_key' })
  })
})

describe('redaction nits', () => {
  it('masks Aadhaar numbers, spaced or not', () => {
    expect(redactText('aadhaar 2345 6789 0123 on file')).toBe('aadhaar [aadhaar] on file')
    expect(redactText('id 234567890123.')).toBe('id [aadhaar].')
    expect(redactText('2345-6789-0123')).toBe('[aadhaar]')
    // Not Aadhaar: starts with 0 or 1, or is part of a longer number.
    expect(redactText('ref 1234 5678 9012')).toBe('ref 1234 5678 9012')
    expect(redactText('ts 17594000001234')).toBe('ts 17594000001234')
  })

  it('masks the values Postgres echoes back in error messages', () => {
    expect(redactText('Key (full_name, dob)=(Ravi Kumar, 2014-05-01) already exists.')).toBe('Key ([redacted]')
    expect(redactText('invalid input syntax for type uuid: "Ravi Kumar"')).toBe(
      'invalid input syntax for type uuid: "[redacted]"',
    )
    expect(redactText('invalid input value for enum fee_mode: "Ravi"')).toBe(
      'invalid input value for enum fee_mode: "[redacted]"',
    )
  })

  it('masks more Postgres echoes: expression keys, nested or unbalanced values, other rejected inputs', () => {
    expect(redactText('Key (lower(full_name))=(ravi kumar) already exists.')).toBe('Key ([redacted]')
    expect(redactText('Key (name)=(Ravi (Kumar) already exists.')).toBe('Key ([redacted]')
    expect(redactText('Key (a, b)=(x, (y, (z))) is not present in table "t".')).toBe('Key ([redacted]')
    expect(redactText('Key (name)=(Ravi Kumar')).toBe('Key ([redacted]')
    expect(redactText('date/time field value out of range: "1990-31-12"')).toBe(
      'date/time field value out of range: "[redacted]"',
    )
    expect(redactText('malformed array literal: "{Ravi"')).toBe('malformed array literal: "[redacted]"')
    expect(redactText('value "99999999999" is out of range for type integer')).toBe(
      'value "[redacted]" is out of range for type integer',
    )
    expect(redactText('invalid input syntax for type uuid: "Ravi" Kumar"')).toBe(
      'invalid input syntax for type uuid: "[redacted]"',
    )
  })

  it('masks Aadhaar with mixed separators or after an underscore', () => {
    expect(redactText('2345-6789 0123')).toBe('[aadhaar]')
    expect(redactText('aadhaar_2345 6789 0123')).toBe('aadhaar_[aadhaar]')
  })

  it('stays fast on huge inputs (bounded patterns, capped length)', () => {
    for (const evil of ['1'.repeat(100_000), 'a'.repeat(100_000), 'Key ('.repeat(20_000), 'for type '.repeat(10_000)]) {
      expect(fastestMs(() => redactText(evil), 3)).toBeLessThan(200)
    }
    expect(redactText('x'.repeat(10_000))).toMatch(/\.\.\.\[truncated\]$/)
  })

  it('drops request and query payloads whole', () => {
    expect(
      redact({ body: { note: 'x' }, payload: 'y', query: 'select', params: [1], headers: { a: 'b' }, ok: 1 }),
    ).toEqual({
      body: REDACTED,
      payload: REDACTED,
      query: REDACTED,
      params: REDACTED,
      headers: REDACTED,
      ok: 1,
    })
  })
})

describe('more formats', () => {
  it('masks Aadhaar after a hyphen, with dots, or glued to letters, but not inside a UUID', () => {
    expect(redactText('aadhaar-2345 6789 0123')).toBe('aadhaar-[aadhaar]')
    expect(redactText('2345.6789.0123')).toBe('[aadhaar]')
    expect(redactText('UID234567890123')).toBe('UID[aadhaar]')
    expect(redactText('id 019a3b2c-9876-7543-8210-aabbccddeeff')).toBe('id 019a3b2c-9876-7543-8210-aabbccddeeff')
  })

  it('masks mobiles written with dots or parentheses', () => {
    expect(redactText('call 98765.43210')).toBe('call [phone]')
    expect(redactText('call (+91) 98765 43210')).toBe('call [phone]')
    expect(redactText('call +91.98765.43210')).toBe('call [phone]')
  })

  it("masks a check constraint's failing row", () => {
    expect(redactText('Failing row contains (1, Ravi Kumar, 9876543210).')).toBe('Failing row contains ([redacted]')
  })
})

// Adversarial inputs: the shapes that make a backtracking pattern rescan from many starting points.
const ADVERSARIAL: Record<string, string> = {
  keyEquals: 'Key ()=()=()=('.repeat(600),
  keyOpen: 'Key ('.repeat(1700),
  failingRow: 'Failing row contains ('.repeat(380),
  forType: 'for type '.repeat(950),
  forTypeWords: 'for type aaaa '.repeat(600),
  literal: 'literal: '.repeat(950),
  valueQuote: 'value "'.repeat(1200),
  valueNoClose: `value "${'a'.repeat(8000)}`,
  digits: '9'.repeat(8192),
  spacedDigits: '2345 '.repeat(1700),
  dottedDigits: '9876.'.repeat(1700),
  words: 'a'.repeat(8192),
  atSigns: 'a@'.repeat(4096),
  emailish: 'a.b@c.'.repeat(1400),
  plus91: '+91 '.repeat(2000),
  parens: '(+91)'.repeat(1600),
  paramsLines: '\nparams: x'.repeat(800),
}

describe('redaction runs in linear time', () => {
  it('runs each pattern on adversarial 8 KB inputs in under 20 ms', () => {
    const slowest: Record<string, number> = {}
    for (const [name, pattern] of Object.entries(REDACTION_PATTERNS)) {
      for (const [shape, input] of Object.entries(ADVERSARIAL)) {
        const text = input.slice(0, 8 * 1024)
        const ms = fastestMs(() => text.replace(pattern, ''))
        expect(ms, `${name} on ${shape}`).toBeLessThan(20)
        slowest[name] = Math.max(slowest[name] ?? 0, ms)
      }
    }
    console.log(
      'slowest ms per pattern on adversarial 8 KB inputs:',
      JSON.stringify(slowest, (_k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)),
    )
  })

  it('redacts a log object with 50 adversarial 8 KB fields in under 100 ms', () => {
    const shapes = Object.values(ADVERSARIAL)
    const object = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`field${i}`, shapes[i % shapes.length]!]))
    const ms = fastestMs(() => redact(object))
    console.log(`50 adversarial fields: ${ms.toFixed(1)} ms`)
    expect(ms).toBeLessThan(100)
  })
})

describe('visit coordinates (review M7)', () => {
  it('masks latitude, longitude and coordinate keys whatever their spelling', () => {
    expect(
      redact({
        lat: 12.97,
        lng: 77.59,
        latitude: 12.97,
        longitude: 77.59,
        coords: { lat: 12.97, lng: 77.59 },
        visit: { lat: 12.97, lng: 77.59, accuracyM: 12, outcome: 'interested' },
        latency: 30,
        language: 'en',
      }),
    ).toEqual({
      lat: REDACTED,
      lng: REDACTED,
      latitude: REDACTED,
      longitude: REDACTED,
      coords: REDACTED,
      visit: { lat: REDACTED, lng: REDACTED, accuracyM: 12, outcome: 'interested' },
      latency: 30,
      language: 'en',
    })
  })
})
