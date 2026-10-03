// Field rules on responses (Prompt 6): hideFields() strips properties a role may not see, by exact name or by a
// key rule; the audit log's before/after use the key rule (AUDIT_FIELDS), since any record's fields can appear there.
import { describe, expect, it } from 'vitest'
import { DEFAULT_FIELD_PERMISSIONS, DEFAULT_PERMISSIONS, principalFor, type Principal } from '@shared/permissions'
import { auditEntityFieldOf, auditFieldOf } from '../audit/audit'
import { hideFields } from '../http/permission'

const ids = { userId: 'u', staffId: null, sectionIds: [], childIds: [] }
const as = (fields: Principal['fields']): Principal => ({
  ...principalFor('admin', 'school', DEFAULT_PERMISSIONS, DEFAULT_FIELD_PERMISSIONS, ids),
  fields,
})

describe('hideFields', () => {
  it('strips named properties at any depth when the flag is off, and keeps them when on', () => {
    const body = { name: 'Asha', basicPayPaise: 1, nested: [{ basicPayPaise: 2, x: 1 }] }
    expect(hideFields(as({ salaries: false }), body, { basicPayPaise: 'salaries' })).toEqual({
      name: 'Asha',
      nested: [{ x: 1 }],
    })
    expect(hideFields(as({ salaries: true }), body, { basicPayPaise: 'salaries' })).toEqual(body)
  })

  it('takes a key rule too', () => {
    const body = { before: { basicPayPaise: 1, house: 'Blue' }, after: { basicPayPaise: 2, house: 'Red' } }
    expect(hideFields(as({ salaries: false }), body, auditFieldOf)).toEqual({
      before: { house: 'Blue' },
      after: { house: 'Red' },
    })
  })
})

describe('AUDIT_FIELDS (auditFieldOf)', () => {
  it.each([
    ['basicPayPaise', 'salaries'],
    ['salary', 'salaries'],
    ['grossSalary', 'salaries'],
    ['payPaise', 'salaries'],
    ['netPay', 'salaries'],
    ['feeDue', 'fee_dues'],
    ['duePaise', 'fee_dues'],
    ['amountDue', 'fee_dues'],
    ['feeStatus', 'fee_dues'],
    ['guardianPhones', 'guardian_phones'],
    ['phone', 'guardian_phones'],
    ['healthNotes', 'health_notes'],
    ['health', 'health_notes'],
    ['payrollMonth', 'salaries'],
    ['ctc', 'salaries'],
    ['hraPaise', 'salaries'],
    ['wages', 'salaries'],
    ['stipend', 'salaries'],
    ['balancePaise', 'fee_dues'],
    ['outstanding', 'fee_dues'],
    ['arrears', 'fee_dues'],
    ['whatsapp', 'guardian_phones'],
    ['contactNumber', 'guardian_phones'],
    // Emails are contact details too (Prompt 9): masked in the log, hidden without guardian_phones.
    ['email', 'guardian_phones'],
    ['guardianEmails', 'guardian_phones'],
    ['mail', 'guardian_phones'],
  ])('%s → %s', (key, field) => {
    expect(auditFieldOf(key)).toBe(field)
  })

  it.each(['levels', 'allowed', 'house', 'name', 'from', 'to', 'method', 'payment_mode_label'])(
    '%s is not a field',
    (key) => {
      expect(auditFieldOf(key)).toBeUndefined()
    },
  )
})

describe('audit entity types guarded as a whole', () => {
  it.each([
    ['salary_structure', 'salaries'],
    ['payroll_run', 'salaries'],
    ['payslip', 'salaries'],
    ['fee_account', 'fee_dues'],
    ['invoice', 'fee_dues'],
  ])('%s → %s', (type, field) => {
    expect(auditEntityFieldOf(type)).toBe(field)
  })

  it.each(['role_permissions', 'field_permissions', 'user', 'school', 'student'])('%s is not guarded', (type) => {
    expect(auditEntityFieldOf(type)).toBeUndefined()
  })
})
