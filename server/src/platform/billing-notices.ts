// Billing (Prompt 32; PRD BILL-3, BILL-4): telling a school about its invoice, and the owner's Suspend action.
//
// Sending goes through the ONE outbound message gateway (src/messaging/gateway.ts), as an email to the school's
// billing address with purpose 'platform_invoice' (a system message: the platform's own, never billed to the school).
// No email provider is called from here: the gateway's email transport is the logging stub unless SES is configured
// and approved, staging reaches only its allowlist, and a school in test mode only its whitelist. What the gateway
// did (delivered, or why not) is recorded in billing_notices and the platform audit.
//
// An owner sends an invoice or a reminder by pressing a button: nothing here is on a timer. Payments are recorded by
// hand, so an automatic reminder could chase a school that has paid but whose payment isn't entered yet.
//
// Suspending for an unpaid invoice is the owner's decision and only theirs. It is offered once the invoice has
// something outstanding, a reminder went out after the due date and the grace period is over; it then moves the
// school Live → Suspended through the lifecycle's own door (transition_school), with the invoice as the reason.
import { sql } from 'drizzle-orm'
import {
  formatBillingDay,
  GST_HALF_RATE_BP,
  GST_RATE_BP,
  type InvoiceNoticeKind,
  type InvoiceView,
} from '@shared/billing'
import { formatMonthYear } from '@shared/format'
import { formatPaise } from '@shared/usage'
import type { PlatformTx } from '../db/school-scope'
import { AppError } from '../lib/errors'
import type { MessageGateway, OutboundMessage, SendResult } from '../messaging/gateway'
import { maskAddress } from '../messaging/mask'
import { lockInvoice } from './billing-invoices'
import { invoiceView } from './billing-read'
import { auditBilling, type BillingWriteContext } from './billing-settings'
import { requireOwner } from './onboarding'
import { transitionSchool } from './schools'

const pct = (bp: number) => `${bp / 100}%`

/** The email's subject and plain-text body: the invoice's particulars, so the school can check and pay from it. */
export function invoiceEmail(view: InvoiceView, kind: InvoiceNoticeKind): { subject: string; text: string } {
  const { summary, document } = view
  const month = formatMonthYear(summary.month, 'en')
  const supplier = document.supplier.name ?? 'ZoCampus'
  const lines = document.lines.map(
    (l) => `${l.lineNo}. ${l.description}: ${formatPaise(l.taxablePaise)} (SAC ${l.sac ?? ''})`,
  )
  const tax =
    document.regime === 'intra_state'
      ? [
          `CGST ${pct(GST_HALF_RATE_BP)}: ${formatPaise(document.totals.cgstPaise)}`,
          `SGST ${pct(GST_HALF_RATE_BP)}: ${formatPaise(document.totals.sgstPaise)}`,
        ]
      : [`IGST ${pct(GST_RATE_BP)}: ${formatPaise(document.totals.igstPaise)}`]
  const { balance } = summary
  const standing = [
    ...(balance.creditedPaise ? [`Credit notes: ${formatPaise(balance.creditedPaise)}`] : []),
    ...(balance.paidPaise ? [`Received: ${formatPaise(balance.paidPaise)}`] : []),
    `Outstanding: ${formatPaise(balance.outstandingPaise)}`,
  ]
  const bank = document.bank
  const body = [
    `Tax invoice ${summary.invoiceNo} from ${supplier} (GSTIN ${document.supplier.gstin ?? ''})`,
    [document.supplier.address, document.supplier.city, document.supplier.state, document.supplier.pincode]
      .filter(Boolean)
      .join(', '),
    `To: ${document.buyer.name ?? ''}${document.buyer.gstin ? ` (GSTIN ${document.buyer.gstin})` : ''}`,
    `For: ${month}. Place of supply: ${document.placeOfSupply.state ?? ''} (${document.placeOfSupply.code ?? ''}).`,
    `Invoice date: ${formatBillingDay(summary.issuedOn)}. Due: ${formatBillingDay(summary.dueOn)}.`,
    '',
    ...lines,
    '',
    `Taxable value: ${formatPaise(document.totals.taxablePaise)}`,
    ...tax,
    `Total: ${formatPaise(document.totals.totalPaise)} (${document.amountInWords})`,
    ...standing,
    '',
    `Pay by bank transfer to ${bank.accountName ?? ''}, ${bank.bankName ?? ''}, account ${bank.accountNumber ?? ''}, IFSC ${bank.ifsc ?? ''}. Please quote ${summary.invoiceNo}.`,
    `This email carries the invoice's particulars. The signed invoice (PDF) is sent to you separately; for a copy, or any question, write to ${document.supplier.email ?? 'us'}.`,
  ]
  if (kind === 'reminder') {
    const late =
      balance.daysOverdue > 0
        ? `It was due on ${formatBillingDay(summary.dueOn)} and is ${balance.daysOverdue} ${balance.daysOverdue === 1 ? 'day' : 'days'} overdue.`
        : `It is due on ${formatBillingDay(summary.dueOn)}.`
    return {
      subject: `Reminder: invoice ${summary.invoiceNo} for ${month}, ${formatPaise(balance.outstandingPaise)} outstanding`,
      text: [
        `This is a reminder that ${formatPaise(balance.outstandingPaise)} is outstanding on invoice ${summary.invoiceNo}. ${late}`,
        'If you have already paid, please reply with the payment reference so we can record it.',
        '',
        ...body,
      ].join('\n'),
    }
  }
  return {
    subject: `Invoice ${summary.invoiceNo} for ${month}: ${formatPaise(document.totals.totalPaise)}`,
    text: body.join('\n'),
  }
}

export interface PlannedNotice {
  view: InvoiceView
  message: OutboundMessage
  to: string
}

/** Checks the notice can go (an owner, a billing email, something outstanding for a reminder) and writes its email. */
export async function planInvoiceNotice(
  tx: PlatformTx,
  input: { invoiceId: string; kind: InvoiceNoticeKind; platformUserId: string; now: Date },
): Promise<PlannedNotice> {
  await requireOwner(tx, input.platformUserId, 'send an invoice')
  const view = await invoiceView(tx, input.invoiceId, input.now)
  const to = view.school.billingEmail
  if (!to) {
    throw new AppError('conflict', `${view.school.name} has no billing email. Add one in its billing profile first.`, {
      details: { billingEmailMissing: true },
    })
  }
  if (input.kind === 'reminder' && view.summary.balance.outstandingPaise === 0) {
    throw new AppError(
      'conflict',
      `Nothing is outstanding on ${view.summary.invoiceNo}: there is nothing to remind about.`,
    )
  }
  const { subject, text } = invoiceEmail(view, input.kind)
  return {
    view,
    to,
    message: {
      channel: 'email',
      to,
      recipient: { phone: null, email: to },
      purpose: 'platform_invoice',
      title: subject,
      text,
      schoolName: view.school.name,
    },
  }
}

/** What the gateway did with the one email, as message_log's status. */
export function noticeStatus(result: SendResult): string {
  if (result.delivered > 0) return 'delivered'
  const held = Object.entries(result.byStatus).find(([status, n]) => status !== 'delivered' && n > 0)
  return held?.[0] ?? 'failed'
}

/** Records that a notice was handed to the gateway, and what became of it. */
export async function recordInvoiceNotice(
  tx: PlatformTx,
  input: BillingWriteContext & {
    invoiceId: string
    kind: InvoiceNoticeKind
    to: string
    status: string
    /** A real email provider took it (false: the logging stub, so nothing reached the school). */
    live: boolean
    /** Made once per send, so recording it again (a retry after a lost answer) writes nothing twice. */
    noticeId: string
  },
): Promise<InvoiceView> {
  const { noticeId } = input
  const masked = maskAddress(input.to)
  const inserted = await tx.execute(sql`
    INSERT INTO billing_notices (id, invoice_id, kind, status, recipient_masked, live, sent_at, sent_by)
    VALUES (${noticeId}, ${input.invoiceId}, ${input.kind}, ${input.status}, ${masked}, ${input.live},
            ${input.now.toISOString()}::timestamptz, ${input.platformUserId})
    ON CONFLICT (id) DO NOTHING`)
  const view = await invoiceView(tx, input.invoiceId, input.now)
  if (!inserted.rowCount) return view
  await auditBilling(tx, input, {
    action: input.kind === 'reminder' ? 'billing.reminder_sent' : 'billing.invoice_sent',
    entityType: 'billing_invoice',
    entityId: input.invoiceId,
    schoolId: view.school.id,
    after: {
      invoiceNo: view.summary.invoiceNo,
      status: input.status,
      live: input.live,
      recipient: masked,
      outstandingPaise: view.summary.balance.outstandingPaise,
    },
  })
  return view
}

/** Sends one planned notice through the gateway and says what it did. Never throws for a failed delivery. */
export async function dispatchInvoiceNotice(
  gateway: MessageGateway,
  plan: PlannedNotice,
): Promise<{ status: string; live: boolean }> {
  const result = await gateway.dispatch([plan.message], { scope: { schools: [plan.view.school.id] } })
  // Live only when a real email provider is wired: the logging stub "delivers" to the server log and nobody else.
  return { status: noticeStatus(result), live: gateway.wired('email') }
}

/**
 * POST /api/platform/billing/invoices/:id/suspend-school: the owner suspends the school for this unpaid invoice.
 * Refused until the invoice allows it (suspendBlockers). The move itself is the lifecycle's (transition_school),
 * with its own audit row; the reason names the invoice.
 */
export async function suspendForInvoice(
  tx: PlatformTx,
  input: BillingWriteContext & { invoiceId: string; confirm: string; contactConfirmed?: boolean },
): Promise<InvoiceView> {
  await requireOwner(tx, input.platformUserId, 'suspend a school')
  await lockInvoice(tx, input.invoiceId)
  const view = await invoiceView(tx, input.invoiceId, input.now)
  if (input.confirm.trim() !== view.summary.invoiceNo) {
    throw new AppError('validation_failed', `Type ${view.summary.invoiceNo} to confirm.`, {
      details: [{ path: 'confirm', message: `Type ${view.summary.invoiceNo} to confirm.`, code: 'custom' }],
    })
  }
  if (view.suspendBlockers.length) {
    throw new AppError(
      'conflict',
      `The school can’t be suspended for this invoice yet. ${view.suspendBlockers.join(' ')}`,
      {
        details: { blockers: view.suspendBlockers },
      },
    )
  }
  // No reminder reached the school by email (only the logging stub took them): the owner vouches for the contact.
  if (view.suspendNeedsContactConfirmed && input.contactConfirmed !== true) {
    throw new AppError(
      'conflict',
      'No email provider is configured, so the reminder was only logged and did not reach the school. Contact the school yourself, then confirm that you have.',
      { details: { contactConfirmationNeeded: true } },
    )
  }
  const { balance } = view.summary
  const told = view.suspendNeedsContactConfirmed
    ? ' The reminder was only logged (no email provider); the owner confirmed having contacted the school.'
    : ''
  await transitionSchool(tx, {
    schoolId: view.school.id,
    request: {
      to: 'suspended',
      reason: `Unpaid invoice ${view.summary.invoiceNo}: ${formatPaise(balance.outstandingPaise)} outstanding, due ${formatBillingDay(view.summary.dueOn)}, grace period ended ${formatBillingDay(balance.graceEndsOn)}.${told}`,
    },
    platformUserId: input.platformUserId,
    requestId: input.requestId,
    now: input.now,
  })
  return invoiceView(tx, input.invoiceId, input.now)
}
