// Billing (Prompt 32; PRD BILL-3): issuing a tax invoice from the draft the owner reviewed. Platform console only, as
// platform_app inside withPlatform; an owner's action; one transaction.
//
// Issuing, in order, all inside the caller's transaction:
//   1. the school-month lock (0030 billing_lock): issuing a school's month is one at a time, so two owners pressing
//      Issue together can't both pass the checks. UNIQUE (school_id, period_month, revision) is the real guard, and
//      the insert trigger takes the same lock for anyone writing by hand;
//   2. the month's standing invoice: if one exists that is not credited in full, the issue is refused (409). Issuing a
//      month twice never bills twice;
//   3. the document is built again NOW from the closed usage month, the school's plan and the supplier's details
//      (billing-drafts.ts buildInvoice). It must be exactly the draft that was prepared and that the owner sent back
//      (the content hash): if anything has changed since, the issue is refused and the draft has to be prepared and
//      read again. Anything that blocks it (supplier details missing, a bad GSTIN) refuses it too;
//   4. the number, last: the series row of the invoice date's financial year FOR UPDATE, moved one step. The row
//      stays locked until commit, so two issues never get one number, and an issue that fails after taking one rolls
//      the step back with everything else: the series is gapless;
//   5. the invoice and its lines (the database checks the number, the GST arithmetic of each line, the messaging
//      lines against usage_daily and, at commit, that the totals are the sums of the lines), the draft's removal,
//      and the platform_audit row.
//
// An issued invoice never changes (0030's append-only triggers). It is corrected by a credit note (billing-payments.ts).
import { sql } from 'drizzle-orm'
import { addDays, billingDocumentNo, financialYearOf, type BillingSeries, type InvoiceView } from '@shared/billing'
import { formatPaise, istDayOf, monthFirstDay } from '@shared/usage'
import type { PlatformTx } from '../db/school-scope'
import { AppError, pgCodeOf } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { buildInvoice, checkBillingMonth, loadBillingSchool, usageClosedAt } from './billing-drafts'
import { invoiceView } from './billing-read'
import { auditBilling, supplierSettings, type BillingWriteContext } from './billing-settings'
import { requireOwner } from './onboarding'

/** The lock issuing a school's month takes (0030 billing_invoices_guard takes the same one). */
export async function lockSchoolMonth(tx: PlatformTx, schoolId: string, month: string): Promise<void> {
  await tx.execute(sql`SELECT billing_lock(${`school-month:${schoolId.toLowerCase()}:${month}`})`)
}

/** The lock credit notes, payments and reversals of one invoice take (0030's guards take the same one). */
export async function lockInvoice(tx: PlatformTx, invoiceId: string): Promise<void> {
  await tx.execute(sql`SELECT billing_lock(${`invoice:${invoiceId.toLowerCase()}`})`)
}

/**
 * The next number of a series in a financial year, taken under the series row's lock. Call it last, just before the
 * insert it numbers: the lock is held to the end of the transaction.
 */
export async function takeBillingNumber(
  tx: PlatformTx,
  series: BillingSeries,
  financialYear: string,
): Promise<{ seq: number; no: string }> {
  // The first document of a financial year opens its series (concurrent openers: one inserts, the rest find it).
  await tx.execute(sql`
    INSERT INTO billing_number_series (series, financial_year, next_value) VALUES (${series}, ${financialYear}, 1)
    ON CONFLICT (series, financial_year) DO NOTHING`)
  const { rows } = await tx.execute<{ next_value: number }>(sql`
    SELECT next_value FROM billing_number_series
     WHERE series = ${series} AND financial_year = ${financialYear} FOR UPDATE`)
  const row = rows[0]
  if (!row) throw new Error('takeBillingNumber: the series row is missing after its insert')
  await tx.execute(sql`
    UPDATE billing_number_series SET next_value = next_value + 1
     WHERE series = ${series} AND financial_year = ${financialYear}`)
  const seq = Number(row.next_value)
  return { seq, no: billingDocumentNo(series, financialYear, seq) }
}

/** What the database's own checks say, as the API's errors. */
export function billingDbError(error: unknown): AppError | null {
  const code = pgCodeOf(error)
  const message = error instanceof Error ? error.message.replace(/^billing: /, '') : ''
  switch (code) {
    case 'BL001':
      return new AppError('conflict', 'This school is not invoiced for that month.')
    case 'BL002':
      return new AppError('conflict', 'The invoice number could not be taken in order. Try again.')
    case 'BL003':
      return new AppError('conflict', 'The earlier invoice for this month is not credited in full.')
    case 'BL004':
    case 'BL005':
      return new AppError('conflict', 'The document did not pass the database’s checks on its lines and totals.')
    case 'BL006':
      return new AppError(
        'conflict',
        `That credit can’t be given: ${message || 'it is more than is left on the line.'}`,
      )
    case 'BL007':
      return new AppError('conflict', `That payment can’t be recorded: ${message || 'it is more than is outstanding.'}`)
    case 'BL008':
      return new AppError('conflict', `No day is invoiced twice: ${message || 'another invoice covers these days.'}`)
    // A CHECK the checks above should have caught: refused, not a crash.
    case '23514':
      return new AppError('conflict', 'The document did not pass the database’s checks. Nothing was written.')
    default:
      return null
  }
}

/**
 * POST /api/platform/billing/invoices: an owner issues a school's month. `contentHash` is the draft the owner
 * reviewed. Returns the issued invoice.
 */
export async function issueInvoice(
  tx: PlatformTx,
  input: BillingWriteContext & { schoolId: string; month: string; contentHash: string },
): Promise<InvoiceView> {
  const { schoolId, month, now } = input
  await requireOwner(tx, input.platformUserId, 'issue an invoice')
  checkBillingMonth(month, now)
  await lockSchoolMonth(tx, schoolId, month)
  const closedAt = await usageClosedAt(tx, month)
  if (!closedAt) {
    throw new AppError(
      'conflict',
      `${month} is still open in Usage & cost. Close the month first: invoices bill a closed month.`,
    )
  }
  const school = await loadBillingSchool(tx, schoolId)
  const built = await buildInvoice(tx, { school, month, closedAt, supplier: await supplierSettings(tx) })
  if (built.kind === 'invoiced') {
    const { rows } = await tx.execute<{ invoice_no: string }>(sql`
      SELECT invoice_no FROM billing_invoices
       WHERE school_id = ${schoolId} AND period_month = ${monthFirstDay(month)}::date
       ORDER BY revision DESC LIMIT 1`)
    throw new AppError(
      'conflict',
      `${school.name} is already invoiced for ${month} (${rows[0]?.invoice_no ?? 'an invoice exists'}). Correct it with a credit note.`,
      { details: { alreadyInvoiced: true } },
    )
  }
  if (built.kind === 'not_billable') {
    throw new AppError('conflict', `${school.name} is not invoiced for ${month}.`, {
      details: { reason: built.reason },
    })
  }
  const { document } = built
  const { rows: drafts } = await tx.execute<{ content_hash: string }>(sql`
    SELECT content_hash FROM billing_invoice_drafts
     WHERE school_id = ${schoolId} AND period_month = ${monthFirstDay(month)}::date FOR UPDATE`)
  if (!drafts[0]) {
    throw new AppError('conflict', 'Prepare the draft and read it before issuing.', { details: { draftMissing: true } })
  }
  if (drafts[0].content_hash !== built.contentHash || input.contentHash !== built.contentHash) {
    throw new AppError(
      'conflict',
      'The details this draft was built from have changed since it was prepared. Prepare it again and read it before issuing.',
      { details: { draftChanged: true } },
    )
  }
  if (built.blockers.length) {
    throw new AppError('conflict', `This invoice can’t be issued yet. ${built.blockers.join(' ')}`, {
      details: { blockers: built.blockers },
    })
  }
  // The blockers above guarantee these; the checks keep the types honest and the database has its own CHECKs.
  const { regime, supplier, buyer, placeOfSupply } = document
  if (!regime || !supplier.gstin || !supplier.stateCode || !placeOfSupply.code) {
    throw new AppError('conflict', 'This invoice can’t be issued yet: the supplier’s or the school’s state is missing.')
  }

  const issuedOn = istDayOf(now)
  const financialYear = financialYearOf(issuedOn)
  const dueOn = addDays(issuedOn, document.paymentTermsDays)
  const invoiceId = uuidv7(now.getTime())
  let replacesId: string | null = null
  if (document.revision > 1) {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM billing_invoices
       WHERE school_id = ${schoolId} AND period_month = ${monthFirstDay(month)}::date
         AND revision = ${document.revision - 1}`)
    replacesId = rows[0]?.id ?? null
  }
  const particulars = {
    supplier,
    bank: document.bank,
    buyer,
    placeOfSupply,
    paymentTermsDays: document.paymentTermsDays,
    notes: document.notes,
    trace: document.trace,
    replacesInvoiceNo: document.replacesInvoiceNo,
  }
  try {
    // Last: the number. From here the series row is locked until this transaction ends.
    const { seq, no } = await takeBillingNumber(tx, 'invoice', financialYear)
    await tx.execute(sql`
      INSERT INTO billing_invoices (id, school_id, period_month, revision, replaces_invoice_id, financial_year, seq,
                                    invoice_no, issued_on, issued_at, issued_by, due_on, grace_days, regime,
                                    supplier_state_code, place_of_supply_code, supplier_gstin, buyer_gstin,
                                    particulars, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise,
                                    amount_in_words)
      VALUES (${invoiceId}, ${schoolId}, ${monthFirstDay(month)}::date, ${document.revision}, ${replacesId},
              ${financialYear}, ${seq}, ${no}, ${issuedOn}::date, ${now.toISOString()}::timestamptz,
              ${input.platformUserId}, ${dueOn}::date, ${document.graceDays}, ${regime}, ${supplier.stateCode},
              ${placeOfSupply.code}, ${supplier.gstin}, ${buyer.gstin}, ${JSON.stringify(particulars)}::jsonb,
              ${document.totals.taxablePaise}, ${document.totals.cgstPaise}, ${document.totals.sgstPaise},
              ${document.totals.igstPaise}, ${document.totals.totalPaise}, ${document.amountInWords})`)
    for (const line of document.lines) {
      await tx.execute(sql`
        INSERT INTO billing_invoice_lines (id, invoice_id, line_no, kind, channel, description, sac, taxable_paise,
                                           rate_bp, cgst_paise, sgst_paise, igst_paise, total_paise, cover_from,
                                           cover_to, detail)
        VALUES (${uuidv7(now.getTime())}, ${invoiceId}, ${line.lineNo}, ${line.kind}, ${line.channel},
                ${line.description}, ${line.sac}, ${line.taxablePaise}, ${line.rateBp}, ${line.cgstPaise},
                ${line.sgstPaise}, ${line.igstPaise}, ${line.totalPaise}, ${line.coverFrom}::date,
                ${line.coverTo}::date, ${JSON.stringify(line.detail)}::jsonb)`)
    }
    // Make the deferred totals check run now, so a failure is this request's error rather than the commit's.
    await tx.execute(sql`SET CONSTRAINTS billing_invoices_totals, billing_invoice_lines_totals IMMEDIATE`)
    await tx.execute(sql`SET CONSTRAINTS billing_invoices_totals, billing_invoice_lines_totals DEFERRED`)
    await tx.execute(sql`
      DELETE FROM billing_invoice_drafts
       WHERE school_id = ${schoolId} AND period_month = ${monthFirstDay(month)}::date`)
    await auditBilling(tx, input, {
      action: 'billing.invoice_issued',
      entityType: 'billing_invoice',
      entityId: invoiceId,
      schoolId,
      after: {
        invoiceNo: no,
        month,
        revision: document.revision,
        replaces: document.replacesInvoiceNo,
        issuedOn,
        dueOn,
        regime,
        taxablePaise: document.totals.taxablePaise,
        cgstPaise: document.totals.cgstPaise,
        sgstPaise: document.totals.sgstPaise,
        igstPaise: document.totals.igstPaise,
        totalPaise: document.totals.totalPaise,
        total: formatPaise(document.totals.totalPaise),
      },
    })
  } catch (error) {
    // 23505 on the month's UNIQUE: another issue of this school's month committed first (it can't, under the lock,
    // but the constraint is the guarantee and its error should read like the check above).
    if (pgCodeOf(error) === '23505') {
      throw new AppError('conflict', `${school.name} is already invoiced for ${month}.`, {
        details: { alreadyInvoiced: true },
      })
    }
    throw billingDbError(error) ?? error
  }
  return invoiceView(tx, invoiceId, now)
}
