// Local demo data for Platform → Billing (Prompt 32). Development only, with the usage demo (usageDemoAllowed): never
// on RDS, never through a tunnel.
//
// It enters PLACEHOLDER supplier details, so a developer can issue a demo invoice for Pilot School One without typing
// a company in: every value is obviously made up (the PAN inside the GSTIN is ZZZZZ9999Z, the bank account is zeros)
// and none of it describes a real company. A real environment gets nothing from here: the owner types the real
// details into Billing → Supplier details, and until then invoices can be drafted but not issued.
//
// It writes only where nothing is entered yet, so a re-seed never overwrites what was typed in the console, and it
// goes through the same audited functions as the console. It closes no month and issues no invoice: closing
// September and issuing its invoice are the owner's steps.
import { sql } from 'drizzle-orm'
import type { SupplierSettings } from '@shared/billing'
import { saveSchoolBillingProfile, saveSupplierSettings } from '../../platform/billing-settings'
import { withPlatform, type PlatformDatabase } from '../school-scope'

/** Placeholders only. The SAC codes are examples to be replaced with the ones the owner's accountant confirms. */
export const DEMO_SUPPLIER: SupplierSettings = {
  legalName: 'PLACEHOLDER SUPPLIER (LOCAL DEMO ONLY)',
  tradeName: 'Not a real company',
  address: '000 Placeholder Street',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560000',
  gstin: '29ZZZZZ9999Z1Z4',
  email: 'billing@example.invalid',
  phone: null,
  bankAccountName: 'PLACEHOLDER SUPPLIER (LOCAL DEMO ONLY)',
  bankName: 'Placeholder Bank',
  bankAccountNumber: '000000000000',
  bankIfsc: 'XXXX0000000',
  bankBranch: null,
  sacSubscription: '998314',
  sacMessaging: '998314',
  paymentTermsDays: 15,
  graceDays: 7,
}

/** The pilot school's made-up billing details (the school itself is the usage demo's). */
export const DEMO_PILOT_BILLING = {
  address: '000 Placeholder Road',
  gstin: '29YYYYY0000Y1ZV',
  billingEmail: 'accounts@pilot-one.example.invalid',
}

export async function seedBillingDemo(
  platform: PlatformDatabase,
  input: { now: Date; ownerId: string; pilotSchoolId: string },
): Promise<Record<string, number>> {
  const ctx = { platformUserId: input.ownerId, requestId: 'seed:billing-demo', now: input.now }
  return withPlatform(platform, async (tx) => {
    const { rows: settings } = await tx.execute(sql`SELECT 1 FROM billing_settings`)
    if (!settings.length) await saveSupplierSettings(tx, { ...ctx, settings: DEMO_SUPPLIER })
    const { rows: pilot } = await tx.execute<{
      plan: 'monthly' | 'annual' | null
      monthly_price_paise: number | null
      annual_discount_pct: number
      billing_email: string | null
      gstin: string | null
    }>(sql`
      SELECT plan, monthly_price_paise, annual_discount_pct, billing_email, gstin FROM schools
       WHERE id = ${input.pilotSchoolId}`)
    const school = pilot[0]
    let profile = 0
    if (school?.plan && school.monthly_price_paise !== null && !school.billing_email) {
      await saveSchoolBillingProfile(tx, {
        ...ctx,
        schoolId: input.pilotSchoolId,
        update: {
          plan: school.plan,
          monthlyPricePaise: school.monthly_price_paise,
          annualDiscountPct: school.annual_discount_pct,
          billingEmail: DEMO_PILOT_BILLING.billingEmail,
          gstin: school.gstin ?? DEMO_PILOT_BILLING.gstin,
        },
      })
      profile = 1
    }
    return { supplierPlaceholders: settings.length ? 0 : 1, pilotBillingProfile: profile }
  })
}
