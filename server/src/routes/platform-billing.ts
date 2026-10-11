// /api/platform/billing* billing and GST invoices (Prompt 32; PRD BILL-3, BILL-4). Platform team only
// (permission('platform'): a platform session; a school session is 401 here), as platform_app (withPlatform). Both
// roles read; every write is an owner's (support gets 403), idempotent and audited in platform_audit.
//
//   GET  /billing/settings                    → SupplierSettingsView
//   PUT  /billing/settings                    SupplierSettings                       → SupplierSettingsView
//   GET  /billing/schools/:id                 → SchoolBillingProfile
//   PUT  /billing/schools/:id                 SchoolBillingUpdate                    → SchoolBillingProfile
//   GET  /billing/month                       ?month=YYYY-MM (default: last month)   → BillingMonth
//   POST /billing/drafts                      { month }                              → BillingMonth (drafts prepared)
//   GET  /billing/drafts/:schoolId/:month     → InvoiceDraftView (not a tax invoice)
//   POST /billing/invoices                    { schoolId, month, contentHash }       → InvoiceView (201; issued)
//   GET  /billing/invoices                    ?filter=&school=&page=&pageSize=       → InvoiceList
//   GET  /billing/invoices/:id                → InvoiceView
//   POST /billing/invoices/:id/payments       RecordPaymentRequest                   → InvoiceView
//   POST /billing/payments/:id/reversal       { reason }                             → InvoiceView
//   POST /billing/invoices/:id/credit-notes   CreditNoteRequest                      → InvoiceView
//   GET  /billing/credit-notes/:id            → CreditNoteView
//   POST /billing/invoices/:id/notices        { kind: invoice | reminder }           → InvoiceView (emailed)
//   POST /billing/invoices/:id/suspend-school { confirm: the invoice number, contactConfirmed? } → InvoiceView (never
//                                             automatic; contactConfirmed when no reminder reached the school by email)
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { BILLING_MAX_PAISE, INVOICE_PAYMENT_MODES, isBillingDay, SUPPLIER_LIMITS } from '@shared/billing'
import { isUsageMonth, istDayOf, shiftMonth } from '@shared/usage'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { billingMonth, invoiceDraft, prepareDrafts } from '../platform/billing-drafts'
import { issueInvoice } from '../platform/billing-invoices'
import {
  dispatchInvoiceNotice,
  planInvoiceNotice,
  recordInvoiceNotice,
  suspendForInvoice,
} from '../platform/billing-notices'
import { issueCreditNote, recordPayment, reversePayment } from '../platform/billing-payments'
import { creditNoteView, INVOICE_LIST_FILTERS, invoiceList, invoiceView } from '../platform/billing-read'
import {
  MAX_MONTHLY_PRICE_PAISE,
  saveSchoolBillingProfile,
  saveSupplierSettings,
  schoolBillingProfile,
  supplierSettingsView,
} from '../platform/billing-settings'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function platformUser(c: Context<AppEnv>): string {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return id
}

/** The request's Idempotency-Key (idempotent() has checked it is there and a UUID). */
function idempotencyKey(c: Context<AppEnv>): string {
  const key = c.req.header('idempotency-key')?.toLowerCase()
  if (!key) throw new AppError('idempotency_key_required', 'This request needs an Idempotency-Key header (a UUID).')
  return key
}

const context = (c: Context<AppEnv>) => ({
  platformUserId: platformUser(c),
  requestId: c.var.requestId,
  now: c.var.deps.clock.now(),
})

const month = z.string().refine(isUsageMonth, 'Give the month as YYYY-MM.')
const day = z.string().refine(isBillingDay, 'Give the date as YYYY-MM-DD.')
const byId = z.strictObject({ id: z.uuid() })
const text = (max: number) => z.string().max(max).nullable()

const settingsBody = z.strictObject({
  legalName: text(200),
  tradeName: text(200),
  address: text(300),
  city: text(100),
  state: text(60),
  pincode: text(10),
  gstin: text(20),
  email: text(254),
  phone: text(20),
  bankAccountName: text(200),
  bankName: text(100),
  bankAccountNumber: text(30),
  bankIfsc: text(11),
  bankBranch: text(100),
  sacSubscription: text(6),
  sacMessaging: text(6),
  paymentTermsDays: z
    .number()
    .int()
    .min(SUPPLIER_LIMITS.paymentTermsDays.min)
    .max(SUPPLIER_LIMITS.paymentTermsDays.max),
  graceDays: z.number().int().min(SUPPLIER_LIMITS.graceDays.min).max(SUPPLIER_LIMITS.graceDays.max),
})
const profileBody = z.strictObject({
  plan: z.enum(['monthly', 'annual']),
  monthlyPricePaise: z.number().int().min(0).max(MAX_MONTHLY_PRICE_PAISE),
  annualDiscountPct: z.number().int().min(0).max(50),
  billingEmail: text(254),
  gstin: text(20),
})
const monthQuery = z.strictObject({ month: month.optional() })
const monthBody = z.strictObject({ month })
const draftParam = z.strictObject({ schoolId: z.uuid(), month })
const issueBody = z.strictObject({ schoolId: z.uuid(), month, contentHash: z.string().regex(/^[0-9a-f]{64}$/) })
const listQuery = z.strictObject({
  filter: z.enum(INVOICE_LIST_FILTERS).default('all'),
  school: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})
const paymentBody = z.strictObject({
  amountPaise: z
    .number()
    .int()
    .min(1)
    .max(BILLING_MAX_PAISE * 2),
  paidOn: day,
  mode: z.enum(INVOICE_PAYMENT_MODES),
  reference: z.string().trim().min(1).max(60),
  note: z.string().trim().max(300).optional(),
})
const reasonBody = z.strictObject({ reason: z.string().trim().min(1).max(500) })
const creditBody = z.strictObject({
  reason: z.string().trim().min(1).max(500),
  lines: z
    .array(z.strictObject({ lineId: z.uuid(), taxablePaise: z.number().int().min(1).max(BILLING_MAX_PAISE) }))
    .min(1)
    .max(20)
    .optional(),
})
const noticeBody = z.strictObject({ kind: z.enum(['invoice', 'reminder']) })
const suspendBody = z.strictObject({ confirm: z.string().max(20), contactConfirmed: z.boolean().optional() })

export function platformBillingRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/billing/settings', permission('platform'), async (c) =>
    c.json(await withPlatform(platformDb(c), (tx) => supplierSettingsView(tx))),
  )

  r.put('/billing/settings', permission('platform'), idempotent(), validate('json', settingsBody), async (c) => {
    const settings = c.req.valid('json')
    const view = await withPlatform(platformDb(c), (tx) => saveSupplierSettings(tx, { ...context(c), settings }))
    c.var.log.info({ missing: view.missing.length }, 'billing supplier settings saved')
    return c.json(view, 200)
  })

  r.get('/billing/schools/:id', permission('platform'), validate('param', byId), async (c) =>
    c.json(await withPlatform(platformDb(c), (tx) => schoolBillingProfile(tx, c.req.valid('param').id))),
  )

  r.put(
    '/billing/schools/:id',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', profileBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const update = c.req.valid('json')
      const profile = await withPlatform(platformDb(c), (tx) =>
        saveSchoolBillingProfile(tx, { ...context(c), schoolId: id, update }),
      )
      c.var.log.info({ school_id: id, plan: profile.plan }, 'school billing profile saved')
      return c.json(profile, 200)
    },
  )

  r.get('/billing/month', permission('platform'), validate('query', monthQuery), async (c) => {
    const now = c.var.deps.clock.now()
    // The month to bill is the one that has just ended.
    const asked = c.req.valid('query').month ?? shiftMonth(istDayOf(now).slice(0, 7), -1)
    return c.json(await withPlatform(platformDb(c), (tx) => billingMonth(tx, asked, now)))
  })

  r.post('/billing/drafts', permission('platform'), idempotent(), validate('json', monthBody), async (c) => {
    const body = c.req.valid('json')
    const ctx = context(c)
    const view = await withPlatform(platformDb(c), async (tx) => {
      const result = await prepareDrafts(tx, { month: body.month, now: ctx.now, preparedBy: ctx.platformUserId })
      c.var.log.info({ month: body.month, ...result }, 'invoice drafts prepared')
      return billingMonth(tx, body.month, ctx.now)
    })
    return c.json(view, 200)
  })

  r.get('/billing/drafts/:schoolId/:month', permission('platform'), validate('param', draftParam), async (c) => {
    const { schoolId, month: asked } = c.req.valid('param')
    const now = c.var.deps.clock.now()
    return c.json(await withPlatform(platformDb(c), (tx) => invoiceDraft(tx, { schoolId, month: asked, now })))
  })

  r.post('/billing/invoices', permission('platform'), idempotent(), validate('json', issueBody), async (c) => {
    const body = c.req.valid('json')
    const view = await withPlatform(platformDb(c), (tx) => issueInvoice(tx, { ...context(c), ...body }))
    c.var.log.info({ school_id: body.schoolId, month: body.month, invoice: view.summary.invoiceNo }, 'invoice issued')
    return c.json(view, 201)
  })

  r.get('/billing/invoices', permission('platform'), validate('query', listQuery), async (c) => {
    const q = c.req.valid('query')
    const now = c.var.deps.clock.now()
    return c.json(
      await withPlatform(platformDb(c), (tx) =>
        invoiceList(tx, { filter: q.filter, schoolId: q.school, page: q.page, pageSize: q.pageSize, now }),
      ),
    )
  })

  r.get('/billing/invoices/:id', permission('platform'), validate('param', byId), async (c) => {
    const now = c.var.deps.clock.now()
    return c.json(await withPlatform(platformDb(c), (tx) => invoiceView(tx, c.req.valid('param').id, now)))
  })

  r.post(
    '/billing/invoices/:id/payments',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', paymentBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const request = c.req.valid('json')
      const view = await withPlatform(platformDb(c), (tx) =>
        recordPayment(tx, { ...context(c), invoiceId: id, request, idempotencyKey: idempotencyKey(c) }),
      )
      c.var.log.info({ invoice: view.summary.invoiceNo, standing: view.summary.balance.standing }, 'payment recorded')
      return c.json(view, 200)
    },
  )

  r.post(
    '/billing/payments/:id/reversal',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', reasonBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { reason } = c.req.valid('json')
      const view = await withPlatform(platformDb(c), (tx) =>
        reversePayment(tx, { ...context(c), paymentId: id, reason }),
      )
      c.var.log.info({ invoice: view.summary.invoiceNo }, 'payment reversed')
      return c.json(view, 200)
    },
  )

  r.post(
    '/billing/invoices/:id/credit-notes',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', creditBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const request = c.req.valid('json')
      const view = await withPlatform(platformDb(c), (tx) =>
        issueCreditNote(tx, { ...context(c), invoiceId: id, request, idempotencyKey: idempotencyKey(c) }),
      )
      c.var.log.info({ invoice: view.summary.invoiceNo, creditNotes: view.creditNotes.length }, 'credit note issued')
      return c.json(view, 200)
    },
  )

  r.get('/billing/credit-notes/:id', permission('platform'), validate('param', byId), async (c) =>
    c.json(await withPlatform(platformDb(c), (tx) => creditNoteView(tx, c.req.valid('param').id))),
  )

  r.post(
    '/billing/invoices/:id/notices',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', noticeBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { kind } = c.req.valid('json')
      const ctx = context(c)
      const plan = await withPlatform(platformDb(c), (tx) =>
        planInvoiceNotice(tx, { invoiceId: id, kind, platformUserId: ctx.platformUserId, now: ctx.now }),
      )
      // Through the one gateway (the logging stub unless an email provider is configured and approved).
      const { status, live } = await dispatchInvoiceNotice(c.var.deps.messaging.gateway, plan)
      // The email has gone: recording it is retried under one id, so a hiccup here doesn't lose the record and a
      // lost answer doesn't record it twice. If every try fails the request fails (logged): the owner then sees no
      // notice on the invoice and may send again.
      const noticeId = uuidv7(ctx.now.getTime())
      let view
      for (let attempt = 1; ; attempt++) {
        try {
          view = await withPlatform(platformDb(c), (tx) =>
            recordInvoiceNotice(tx, { ...ctx, invoiceId: id, kind, to: plan.to, status, live, noticeId }),
          )
          break
        } catch (error) {
          if (attempt >= 3) {
            c.var.log.error({ err: error, invoice_id: id, kind, status }, 'invoice notice sent but not recorded')
            throw error
          }
          await new Promise((resolve) => setTimeout(resolve, 200 * attempt))
        }
      }
      c.var.log.info({ invoice: view.summary.invoiceNo, kind, status, live }, 'invoice notice sent')
      return c.json(view, 200)
    },
  )

  r.post(
    '/billing/invoices/:id/suspend-school',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', suspendBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { confirm, contactConfirmed } = c.req.valid('json')
      const view = await withPlatform(platformDb(c), (tx) =>
        suspendForInvoice(tx, { ...context(c), invoiceId: id, confirm, contactConfirmed }),
      )
      c.var.log.info({ invoice: view.summary.invoiceNo, school_id: view.school.id }, 'school suspended for an invoice')
      return c.json(view, 200)
    },
  )

  return r
}
