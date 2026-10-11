// Billing (Prompt 32; PRD BILL-3): the supplier's own details as they print on an invoice, and each school's billing
// profile (plan, price, annual discount, billing email, GSTIN). Platform console only, as platform_app inside
// withPlatform; owners edit, support reads; every change is one platform_audit row with before and after.
//
// Nothing here invents a legal entity: the supplier's name, GSTIN, address and bank details are whatever the owner
// typed, and may be empty. An invoice can be drafted without them and never issued (billing-invoices.ts).
import { sql } from 'drizzle-orm'
import {
  DEFAULT_GRACE_DAYS,
  DEFAULT_PAYMENT_TERMS_DAYS,
  EMAIL_SHAPE,
  SUPPLIER_FIELD_LABEL,
  supplierFieldProblems,
  supplierMissing,
  tidySupplier,
  type SchoolBillingProfile,
  type SchoolBillingUpdate,
  type SupplierSettings,
  type SupplierSettingsView,
} from '@shared/billing'
import { gstinProblem, normalizeGstin } from '@shared/onboarding'
import type { SchoolPlan } from '@shared/platform'
import type { PlatformTx } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { maskAddress } from '../messaging/mask'
import { requireOwner } from './onboarding'

export interface BillingWriteContext {
  platformUserId: string
  requestId: string
  now: Date
}

export const invalidBilling = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })

/** One platform_audit row for a billing action. */
export async function auditBilling(
  tx: PlatformTx,
  ctx: BillingWriteContext,
  entry: {
    action: string
    entityType: string
    entityId?: string | null
    schoolId?: string | null
    before?: Record<string, unknown> | null
    after: Record<string, unknown>
    reason?: string | null
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before,
                                after, reason, request_id)
    VALUES (gen_random_uuid(), 'platform', 'platform', ${ctx.platformUserId}, ${entry.action}, ${entry.entityType},
            ${entry.entityId ?? null}, ${entry.schoolId ?? null},
            ${entry.before ? JSON.stringify(entry.before) : null}::jsonb, ${JSON.stringify(entry.after)}::jsonb,
            ${entry.reason ?? null}, ${ctx.requestId.slice(0, 128)})`)
}

// ── The supplier ────────────────────────────────────────────────────────────────────────────────────────────────────

type SettingsRow = {
  legal_name: string | null
  trade_name: string | null
  address: string | null
  city: string | null
  state: string | null
  pincode: string | null
  gstin: string | null
  email: string | null
  phone: string | null
  bank_account_name: string | null
  bank_name: string | null
  bank_account_number: string | null
  bank_ifsc: string | null
  bank_branch: string | null
  sac_subscription: string | null
  sac_messaging: string | null
  payment_terms_days: number
  grace_days: number
  updated_at: Date
  updated_by_name: string | null
}

const EMPTY: SupplierSettings = {
  legalName: null,
  tradeName: null,
  address: null,
  city: null,
  state: null,
  pincode: null,
  gstin: null,
  email: null,
  phone: null,
  bankAccountName: null,
  bankName: null,
  bankAccountNumber: null,
  bankIfsc: null,
  bankBranch: null,
  sacSubscription: null,
  sacMessaging: null,
  paymentTermsDays: DEFAULT_PAYMENT_TERMS_DAYS,
  graceDays: DEFAULT_GRACE_DAYS,
}

function toSettings(r: SettingsRow): SupplierSettings {
  return {
    legalName: r.legal_name,
    tradeName: r.trade_name,
    address: r.address,
    city: r.city,
    state: r.state,
    pincode: r.pincode,
    gstin: r.gstin,
    email: r.email,
    phone: r.phone,
    bankAccountName: r.bank_account_name,
    bankName: r.bank_name,
    bankAccountNumber: r.bank_account_number,
    bankIfsc: r.bank_ifsc,
    bankBranch: r.bank_branch,
    sacSubscription: r.sac_subscription,
    sacMessaging: r.sac_messaging,
    paymentTermsDays: r.payment_terms_days,
    graceDays: r.grace_days,
  }
}

async function loadSettingsRow(tx: PlatformTx, forUpdate = false): Promise<SettingsRow | null> {
  const { rows } = await tx.execute<SettingsRow>(sql`
    SELECT b.*, (SELECT pu.name FROM platform_users pu WHERE pu.id = b.updated_by) AS updated_by_name
      FROM billing_settings b WHERE b.id ${forUpdate ? sql`FOR UPDATE OF b` : sql``}`)
  return rows[0] ?? null
}

/** The supplier's details as they stand (every field empty until an owner enters them). */
export async function supplierSettings(tx: PlatformTx): Promise<SupplierSettings> {
  const row = await loadSettingsRow(tx)
  return row ? toSettings(row) : { ...EMPTY }
}

/** GET /api/platform/billing/settings */
export async function supplierSettingsView(tx: PlatformTx): Promise<SupplierSettingsView> {
  const row = await loadSettingsRow(tx)
  const settings = row ? toSettings(row) : { ...EMPTY }
  return {
    settings,
    missing: supplierMissing(row ? settings : null),
    updatedAt: row ? new Date(row.updated_at).toISOString() : null,
    updatedBy: row?.updated_by_name ?? null,
  }
}

/** What the audit keeps of the settings: everything but the account number, of which only the last four digits. */
function auditableSettings(s: SupplierSettings): Record<string, unknown> {
  return {
    ...s,
    bankAccountNumber: s.bankAccountNumber ? `••••${s.bankAccountNumber.slice(-4)}` : null,
  }
}

/** PUT /api/platform/billing/settings: an owner enters or corrects the supplier's details. Audited. */
export async function saveSupplierSettings(
  tx: PlatformTx,
  input: BillingWriteContext & { settings: SupplierSettings },
): Promise<SupplierSettingsView> {
  await requireOwner(tx, input.platformUserId, 'change the supplier’s details')
  const next = tidySupplier(input.settings)
  const problems = supplierFieldProblems(next)
  const first = Object.entries(problems)[0]
  if (first) {
    throw new AppError('validation_failed', 'Check the highlighted details.', {
      details: Object.entries(problems).map(([path, message]) => ({
        path,
        message: `${SUPPLIER_FIELD_LABEL[path as keyof typeof SUPPLIER_FIELD_LABEL]}: ${message}`,
        code: 'custom',
      })),
    })
  }
  // One writer at a time, including the very first save (no row to lock yet).
  await tx.execute(sql`SELECT billing_lock('settings')`)
  const beforeRow = await loadSettingsRow(tx, true)
  const before = beforeRow ? toSettings(beforeRow) : { ...EMPTY }
  const changed = (Object.keys(next) as (keyof SupplierSettings)[]).filter((k) => next[k] !== before[k])
  if (changed.length || !beforeRow) {
    await tx.execute(sql`
      INSERT INTO billing_settings (id, legal_name, trade_name, address, city, state, pincode, gstin, email, phone,
                                    bank_account_name, bank_name, bank_account_number, bank_ifsc, bank_branch,
                                    sac_subscription, sac_messaging, payment_terms_days, grace_days, updated_by,
                                    updated_at)
      VALUES (true, ${next.legalName}, ${next.tradeName}, ${next.address}, ${next.city}, ${next.state},
              ${next.pincode}, ${next.gstin}, ${next.email}, ${next.phone}, ${next.bankAccountName}, ${next.bankName},
              ${next.bankAccountNumber}, ${next.bankIfsc}, ${next.bankBranch}, ${next.sacSubscription},
              ${next.sacMessaging}, ${next.paymentTermsDays}, ${next.graceDays}, ${input.platformUserId},
              ${input.now.toISOString()}::timestamptz)
      ON CONFLICT (id) DO UPDATE SET
        legal_name = excluded.legal_name, trade_name = excluded.trade_name, address = excluded.address,
        city = excluded.city, state = excluded.state, pincode = excluded.pincode, gstin = excluded.gstin,
        email = excluded.email, phone = excluded.phone, bank_account_name = excluded.bank_account_name,
        bank_name = excluded.bank_name, bank_account_number = excluded.bank_account_number,
        bank_ifsc = excluded.bank_ifsc, bank_branch = excluded.bank_branch,
        sac_subscription = excluded.sac_subscription, sac_messaging = excluded.sac_messaging,
        payment_terms_days = excluded.payment_terms_days, grace_days = excluded.grace_days,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    const pick = (s: SupplierSettings) => {
      const all = auditableSettings(s)
      return Object.fromEntries(changed.map((k) => [k, all[k]]))
    }
    await auditBilling(tx, input, {
      action: 'billing.settings_changed',
      entityType: 'billing_settings',
      before: beforeRow ? pick(before) : null,
      after: pick(next),
    })
  }
  return supplierSettingsView(tx)
}

// ── A school's billing profile ──────────────────────────────────────────────────────────────────────────────────────

type ProfileRow = {
  id: string
  name: string
  subdomain: string
  state: string | null
  city: string | null
  address: string | null
  gstin: string | null
  plan: SchoolPlan | null
  monthly_price_paise: number | null
  annual_discount_pct: number
  billing_email: string | null
  billing_starts_on: string | null
  is_demo: boolean
  is_training: boolean
}

async function loadProfile(tx: PlatformTx, schoolId: string, forUpdate = false): Promise<ProfileRow> {
  const { rows } = await tx.execute<ProfileRow>(sql`
    SELECT id, name, subdomain, state, city, address, gstin, plan, monthly_price_paise, annual_discount_pct,
           billing_email, billing_starts_on::text AS billing_starts_on, is_demo, is_training
      FROM schools WHERE id = ${schoolId} ${forUpdate ? sql`FOR UPDATE` : sql``}`)
  if (!rows[0]) throw new AppError('not_found', 'There is no such school.')
  return rows[0]
}

function toProfile(r: ProfileRow): SchoolBillingProfile {
  return {
    schoolId: r.id,
    name: r.name,
    subdomain: r.subdomain,
    state: r.state,
    city: r.city,
    address: r.address,
    gstin: r.gstin,
    plan: r.plan,
    monthlyPricePaise: r.monthly_price_paise,
    annualDiscountPct: r.annual_discount_pct,
    billingEmail: r.billing_email,
    billingStartsOn: r.billing_starts_on,
    billable: !r.is_demo && !r.is_training,
  }
}

/** GET /api/platform/billing/schools/:id */
export async function schoolBillingProfile(tx: PlatformTx, schoolId: string): Promise<SchoolBillingProfile> {
  return toProfile(await loadProfile(tx, schoolId))
}

/** The largest monthly price a school can be given: ₹10 lakh, in paise. */
export const MAX_MONTHLY_PRICE_PAISE = 100_000_000

/**
 * PUT /api/platform/billing/schools/:id: an owner sets a school's plan (monthly, or annual prepay with a discount),
 * its monthly price, where its invoices go and its GSTIN. Audited. Never for the demo school or a training sandbox,
 * which are not billed. An issued invoice is not touched: it keeps what it said.
 */
export async function saveSchoolBillingProfile(
  tx: PlatformTx,
  input: BillingWriteContext & { schoolId: string; update: SchoolBillingUpdate },
): Promise<SchoolBillingProfile> {
  await requireOwner(tx, input.platformUserId, 'change a school’s plan')
  const row = await loadProfile(tx, input.schoolId, true)
  if (row.is_demo || row.is_training) {
    throw new AppError('conflict', 'The demo school and training sandboxes are never billed: they have no plan.')
  }
  const { update } = input
  if (!Number.isSafeInteger(update.monthlyPricePaise) || update.monthlyPricePaise < 0) {
    throw invalidBilling('monthlyPricePaise', 'Give the monthly price in whole paise, zero or more.')
  }
  if (update.monthlyPricePaise > MAX_MONTHLY_PRICE_PAISE) {
    throw invalidBilling('monthlyPricePaise', 'That is more than ₹10,00,000 a month.')
  }
  const discount = update.plan === 'annual' ? update.annualDiscountPct : 0
  if (!Number.isInteger(discount) || discount < 0 || discount > 50) {
    throw invalidBilling('annualDiscountPct', 'The annual discount is a whole percentage from 0 to 50.')
  }
  const billingEmail = update.billingEmail?.trim().toLowerCase() || null
  if (billingEmail && (!EMAIL_SHAPE.test(billingEmail) || billingEmail.length > 254)) {
    throw invalidBilling('billingEmail', 'Enter an email address, like accounts@school.in.')
  }
  const gstin = update.gstin?.trim() ? normalizeGstin(update.gstin) : null
  if (gstin) {
    const problem = gstinProblem(gstin, row.state ?? undefined)
    if (problem) throw invalidBilling('gstin', problem)
  }
  const before = {
    plan: row.plan,
    monthlyPricePaise: row.monthly_price_paise,
    annualDiscountPct: row.annual_discount_pct,
    billingEmail: row.billing_email,
    gstin: row.gstin,
  }
  const after = {
    plan: update.plan,
    monthlyPricePaise: update.monthlyPricePaise,
    annualDiscountPct: discount,
    billingEmail,
    gstin,
  }
  const changed = (Object.keys(after) as (keyof typeof after)[]).filter((k) => after[k] !== before[k])
  if (changed.length) {
    await tx.execute(sql`
      UPDATE schools
         SET plan = ${after.plan}, monthly_price_paise = ${after.monthlyPricePaise},
             annual_discount_pct = ${after.annualDiscountPct}, billing_email = ${after.billingEmail},
             gstin = ${after.gstin}
       WHERE id = ${input.schoolId}`)
    // The billing email may be a named person's address: the audit keeps it masked, like every other recipient.
    const pick = (s: typeof before) =>
      Object.fromEntries(
        changed.map((k) => [k, k === 'billingEmail' && s.billingEmail ? maskAddress(s.billingEmail) : s[k]]),
      )
    await auditBilling(tx, input, {
      action: 'billing.school_plan_changed',
      entityType: 'school',
      entityId: input.schoolId,
      schoolId: input.schoolId,
      before: pick(before),
      after: pick(after),
    })
  }
  return toProfile(await loadProfile(tx, input.schoolId))
}
