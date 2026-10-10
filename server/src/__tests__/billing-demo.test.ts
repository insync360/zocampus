// The local billing demo's placeholders (Prompt 32): complete enough to issue a demo invoice, and plainly not real.
import { describe, expect, it } from 'vitest'
import { panOfGstin, supplierFieldProblems, supplierMissing } from '@shared/billing'
import { gstinProblem } from '@shared/onboarding'
import { DEMO_PILOT_BILLING, DEMO_SUPPLIER } from '../db/seed/billing-demo'

describe('the billing demo seed', () => {
  it('passes the same checks as details typed in the console', () => {
    expect(supplierFieldProblems(DEMO_SUPPLIER)).toEqual({})
    expect(supplierMissing(DEMO_SUPPLIER)).toEqual([])
    expect(gstinProblem(DEMO_PILOT_BILLING.gstin, 'Karnataka')).toBeNull()
  })

  it('is obviously made up: it names no company, PAN or bank account', () => {
    expect(DEMO_SUPPLIER.legalName).toMatch(/PLACEHOLDER/)
    expect(panOfGstin(DEMO_SUPPLIER.gstin!)).toBe('ZZZZZ9999Z')
    expect(panOfGstin(DEMO_PILOT_BILLING.gstin)).toBe('YYYYY0000Y')
    expect(DEMO_SUPPLIER.bankAccountNumber).toMatch(/^0+$/)
    expect(DEMO_SUPPLIER.email).toMatch(/\.invalid$/)
    expect(DEMO_PILOT_BILLING.billingEmail).toMatch(/\.invalid$/)
  })
})
