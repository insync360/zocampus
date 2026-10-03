// The audit helper's pure part: before/after are cut to what changed, and personal data is never stored as written.
import { describe, expect, it } from 'vitest'
import { auditDiff, maskAuditValue } from '../audit/audit'

describe('auditDiff', () => {
  it('keeps only the keys that changed', () => {
    expect(
      auditDiff({ name: 'Asha', house: 'Blue', levels: ['view'] }, { name: 'Asha', house: 'Red', levels: ['view'] }),
    ).toEqual({ before: { house: 'Blue' }, after: { house: 'Red' } })
  })

  it('compares arrays and nested values by content', () => {
    expect(auditDiff({ levels: ['view', 'edit'] }, { levels: ['view', 'edit'] })).toBeNull()
    expect(auditDiff({ levels: ['view'] }, { levels: ['view', 'edit'] })).toEqual({
      before: { levels: ['view'] },
      after: { levels: ['view', 'edit'] },
    })
  })

  it('records added and removed keys, and whole creations and deletions', () => {
    expect(auditDiff({ a: 1 }, { b: 2 })).toEqual({ before: { a: 1 }, after: { b: 2 } })
    expect(auditDiff(null, { a: 1 })).toEqual({ before: null, after: { a: 1 } })
    expect(auditDiff({ a: 1 }, null)).toEqual({ before: { a: 1 }, after: null })
  })

  it('is null when nothing changed', () => {
    expect(auditDiff({ allowed: true }, { allowed: true })).toBeNull()
    expect(auditDiff(null, null)).toBeNull()
  })

  it('masks personal data, but still records that it changed', () => {
    const diff = auditDiff(
      {
        phone: '+919845022187',
        email: 'suresh.sharma@gmail.com',
        healthNotes: 'Asthma; inhaler in bag',
        house: 'Blue',
      },
      { phone: '+919845099999', email: 'suresh@outlook.com', healthNotes: 'Asthma', house: 'Blue' },
    )
    expect(diff).toEqual({
      before: { phone: '••••2187', email: 's•••@gmail.com', healthNotes: '[redacted]' },
      after: { phone: '••••9999', email: 's•••@outlook.com', healthNotes: '[redacted]' },
    })
  })

  it('a change hidden by the mask is still recorded (compared before masking)', () => {
    expect(auditDiff({ guardianPhone: '+919845002187' }, { guardianPhone: '+919845112187' })).toEqual({
      before: { guardianPhone: '••••2187' },
      after: { guardianPhone: '••••2187' },
    })
  })
})

describe('maskAuditValue', () => {
  it('masks by key, inside nested objects and arrays too', () => {
    expect(maskAuditValue('mobile', '+91 98450 22187')).toBe('••••2187')
    expect(maskAuditValue('address', '12 MG Road')).toBe('[redacted]')
    expect(maskAuditValue('medicalNotes', 'x')).toBe('[redacted]')
    expect(maskAuditValue('allergies', 'peanuts')).toBe('[redacted]')
    expect(maskAuditValue('guardians', [{ name: 'Suresh', phone: '+919845022187' }])).toEqual([
      { name: 'Suresh', phone: '••••2187' },
    ])
    expect(maskAuditValue('levels', ['view'])).toEqual(['view'])
    expect(maskAuditValue('phone', null)).toBeNull()
    // A personal key hides everything under it, objects and arrays included.
    expect(maskAuditValue('address', { line1: '12 MG Road', city: 'Bengaluru' })).toBe('[redacted]')
    expect(maskAuditValue('medical', [{ condition: 'Asthma' }])).toBe('[redacted]')
  })

  it('masks phone numbers, emails and Aadhaar numbers in free text under any key', () => {
    expect(maskAuditValue('reason', 'Call 98450 22187 or a@b.in')).not.toMatch(/22187|a@b\.in/)
  })
})

describe('maskAuditValue: wider personal data', () => {
  it.each([
    'dob',
    'dateOfBirth',
    'birthPlace',
    'bloodGroup',
    'disability',
    'religion',
    'caste',
    'bankName',
    'accountNumber',
    'ifsc',
    'pan',
    'remark',
    'teacherComment',
    'counsellingNotes',
  ])('%s is redacted', (key) => {
    expect(maskAuditValue(key, 'anything at all')).toBe('[redacted]')
  })

  it('does not take "pan" from inside another word', () => {
    expect(maskAuditValue('company', 'Acme')).toBe('Acme')
  })

  it.each(['contact', 'contactNumber', 'tel', 'telephone', 'emergencyTel'])('%s is masked like a phone', (key) => {
    expect(maskAuditValue(key, '+91 98450 22187')).toBe('••••2187')
  })

  it('masks any 10+ digit number in text; a number value is kept unless its key is personal', () => {
    expect(maskAuditValue('reference', 9845022187)).toBe(9845022187)
    expect(maskAuditValue('note_text', 'ref 123456789012345')).toBe('[redacted]')
    expect(maskAuditValue('reason', 'cheque 123456789012345 bounced')).toBe('cheque [number] bounced')
    expect(maskAuditValue('amountPaise', 4_000_000)).toBe(4_000_000)
  })
})

describe('maskAuditValue: ids and ordinary numbers stay as they are', () => {
  it.each([
    ['accountantId', '019d4657-0000-7acc-99ce-775e68e7f901'],
    ['counsellorId', '019d4657-0000-7acc-99ce-775e68e7f902'],
    ['student_id', '019d4657-0000-7acc-99ce-775e68e7f903'],
    ['entity', '01923456-7890-7123-8123-123456789012'],
    ['conditionalRelease', 'yes'],
    ['countdown', 'ten'],
  ])('%s keeps %s', (key, value) => {
    expect(maskAuditValue(key, value)).toBe(value)
  })

  it('keeps numbers as numbers unless the key says they are a phone, account or Aadhaar', () => {
    expect(maskAuditValue('amountPaise', 123_456_789_012)).toBe(123_456_789_012)
    expect(maskAuditValue('sessionsEnded', 3)).toBe(3)
    expect(maskAuditValue('mobile', 9845022187)).toBe('••••2187')
    expect(maskAuditValue('accountNumber', 123456789012)).toBe('[redacted]')
    expect(maskAuditValue('aadhaar', 234567890123)).toBe('[redacted]')
  })

  it('masks PAN numbers in text', () => {
    expect(maskAuditValue('reason', 'PAN ABCDE1234F on file')).toBe('PAN [pan] on file')
  })
})
