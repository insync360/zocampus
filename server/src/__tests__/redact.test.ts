import { describe, expect, it } from 'vitest'
import { REDACTED, redact, redactText } from '../lib/redact'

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
