import type { ReactNode } from 'react'
import {
  formatBillingDay,
  type InvoiceBank,
  type InvoiceParty,
  type MoneyTotals,
  type TaxRegime,
} from '@shared/billing'
import { cn } from '@/lib/utils'
import { CGST_LABEL, IGST_LABEL, money, SGST_LABEL } from './billingUi'

export interface SheetLine extends MoneyTotals {
  lineNo: number
  description: string
  sac: string | null
}

interface InvoiceSheetProps {
  /** "Tax invoice", "Credit note", or "Draft" for a document that is not one. */
  kind: 'tax_invoice' | 'credit_note' | 'draft'
  /** The document's number; a draft has none. */
  number: string | null
  /** Label and value pairs under the number: the date, the due date, the month, the invoice a credit note is against. */
  facts: [label: string, value: string][]
  supplier: InvoiceParty
  buyer: InvoiceParty
  placeOfSupply: { state: string | null; code: string | null }
  regime: TaxRegime | null
  lines: SheetLine[]
  totals: MoneyTotals
  amountInWords: string
  bank?: InvoiceBank
  notes?: string[]
  /** Credit notes: why. */
  reason?: string
  className?: string
}

const TITLE: Record<InvoiceSheetProps['kind'], string> = {
  tax_invoice: 'Tax invoice',
  credit_note: 'Credit note',
  draft: 'Draft',
}

const th = 'border-b border-line px-2 py-2 text-left text-[11px] font-bold tracking-wide text-ink3 uppercase'
const td = 'border-b border-line px-2 py-2 align-top text-sm text-ink'
const right = 'text-right tabular-nums whitespace-nowrap'

function Party({ heading, party, unregistered }: { heading: string; party: InvoiceParty; unregistered?: boolean }) {
  const missing = <span className="text-ink3">Not entered yet</span>
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-bold tracking-wide text-ink3 uppercase">{heading}</p>
      <p className="mt-1 text-base font-bold text-ink">{party.name ?? missing}</p>
      <p className="text-sm text-ink2">
        {[party.address, party.city].filter(Boolean).join(', ') || missing}
        {party.pincode ? ` ${party.pincode}` : ''}
      </p>
      <p className="text-sm text-ink2">
        {party.state ? `${party.state}${party.stateCode ? ` (state code ${party.stateCode})` : ''}` : missing}
      </p>
      <p className="mt-1 text-sm text-ink">
        <span className="font-semibold">GSTIN:</span>{' '}
        {party.gstin ? <span className="tabular-nums">{party.gstin}</span> : unregistered ? 'Unregistered' : missing}
        {party.pan ? (
          <>
            {' · '}
            <span className="font-semibold">PAN:</span> <span className="tabular-nums">{party.pan}</span>
          </>
        ) : null}
      </p>
      {(party.email || party.phone) && <p className="text-sm text-ink2">{[party.email, party.phone].filter(Boolean).join(' · ')}</p>}
    </div>
  )
}

/**
 * The sheet a GST document prints as (Prompt 32): one layout for a draft, an issued tax invoice and a credit note, so
 * what the owner reviews is what is issued. A draft says, in words, that it is not a tax invoice.
 */
export function InvoiceSheet(props: InvoiceSheetProps) {
  const { kind, regime, totals } = props
  const draft = kind === 'draft'
  const taxColumns: [label: string, pick: (l: MoneyTotals) => number][] =
    regime === 'intra_state'
      ? [
          [CGST_LABEL, (l) => l.cgstPaise],
          [SGST_LABEL, (l) => l.sgstPaise],
        ]
      : regime === 'inter_state'
        ? [[IGST_LABEL, (l) => l.igstPaise]]
        : []
  const totalRows: [label: ReactNode, value: ReactNode][] = [
    ['Taxable value', money(totals.taxablePaise)],
    ...taxColumns.map(([label, pick]): [ReactNode, ReactNode] => [label, money(pick(totals))]),
    ...(regime === null ? ([['GST 18%', <span className="text-ink3">Not computed yet</span>]] as [ReactNode, ReactNode][]) : []),
  ]
  return (
    <article
      className={cn('relative bg-paper text-ink', props.className)}
      data-testid="invoice-sheet"
      aria-label={draft ? 'Draft: not a tax invoice' : `${TITLE[kind]} ${props.number ?? ''}`}
    >
      {draft && (
        <p className="mb-5 rounded-control border-2 border-dashed border-line bg-paper2 px-4 py-3 text-sm font-semibold text-ink" data-testid="draft-banner">
          DRAFT: NOT A TAX INVOICE. It has no invoice number, it may still change, and it can’t be used to claim input tax credit.
        </p>
      )}
      <header className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-ink pb-5">
        <Party heading={kind === 'credit_note' ? 'Issued by' : 'Supplier'} party={props.supplier} />
        <div className="text-right">
          <p className="text-2xl font-extrabold tracking-tight text-ink uppercase">{draft ? 'Draft invoice' : TITLE[kind]}</p>
          <p className="mt-1 text-sm text-ink2">
            <span className="font-semibold text-ink">No.</span>{' '}
            {props.number ? <span className="font-bold text-ink tabular-nums">{props.number}</span> : 'Given when it is issued'}
          </p>
          <dl className="mt-2 space-y-0.5 text-sm">
            {props.facts.map(([label, value]) => (
              <div key={label} className="flex justify-end gap-2">
                <dt className="text-ink3">{label}</dt>
                <dd className="font-semibold text-ink tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </header>

      <section className="grid gap-6 py-5 sm:grid-cols-2">
        <Party heading={kind === 'credit_note' ? 'Issued to' : 'Billed to'} party={props.buyer} unregistered />
        <div>
          <p className="text-[11px] font-bold tracking-wide text-ink3 uppercase">Place of supply</p>
          <p className="mt-1 text-sm font-semibold text-ink">
            {props.placeOfSupply.state ? `${props.placeOfSupply.state} (state code ${props.placeOfSupply.code ?? '—'})` : 'Not known yet'}
          </p>
          <p className="text-sm text-ink2">
            {regime === 'intra_state'
              ? `The supplier’s own state: ${CGST_LABEL} + ${SGST_LABEL}.`
              : regime === 'inter_state'
                ? `Another state than the supplier’s: ${IGST_LABEL}.`
                : 'GST is computed once the supplier’s state and the school’s state are both entered.'}
          </p>
          {props.reason && (
            <>
              <p className="mt-3 text-[11px] font-bold tracking-wide text-ink3 uppercase">Reason</p>
              <p className="mt-1 text-sm text-ink">{props.reason}</p>
            </>
          )}
        </div>
      </section>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={cn(th, 'w-8')}>#</th>
              <th className={th}>Description</th>
              <th className={th}>SAC</th>
              <th className={cn(th, 'text-right')}>Taxable value</th>
              {taxColumns.map(([label]) => (
                <th key={label} className={cn(th, 'text-right')}>
                  {label}
                </th>
              ))}
              <th className={cn(th, 'text-right')}>Total</th>
            </tr>
          </thead>
          <tbody>
            {props.lines.map((line) => (
              <tr key={line.lineNo}>
                <td className={cn(td, 'tabular-nums')}>{line.lineNo}</td>
                <td className={td}>{line.description}</td>
                <td className={cn(td, 'tabular-nums')}>{line.sac ?? <span className="text-ink3">Not entered</span>}</td>
                <td className={cn(td, right)}>{money(line.taxablePaise)}</td>
                {taxColumns.map(([label, pick]) => (
                  <td key={label} className={cn(td, right)}>
                    {money(pick(line))}
                  </td>
                ))}
                <td className={cn(td, right, 'font-semibold')}>{money(line.totalPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="flex flex-wrap items-start justify-between gap-6 py-5">
        <div className="max-w-md min-w-0 text-sm">
          <p className="text-[11px] font-bold tracking-wide text-ink3 uppercase">Amount in words</p>
          <p className="mt-1 font-semibold text-ink">{props.amountInWords}</p>
        </div>
        <dl className="w-full max-w-xs space-y-1 text-sm">
          {totalRows.map(([label, value], i) => (
            <div key={i} className="flex justify-between gap-4">
              <dt className="text-ink2">{label}</dt>
              <dd className="text-right font-medium text-ink">{value}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-4 border-t-2 border-ink pt-2 text-base">
            <dt className="font-bold text-ink">{kind === 'credit_note' ? 'Total credited' : 'Total'}</dt>
            <dd className="text-right font-extrabold text-ink">{money(totals.totalPaise)}</dd>
          </div>
        </dl>
      </section>

      {(props.bank || (props.notes && props.notes.length > 0)) && (
        <section className="grid gap-6 border-t border-line py-5 sm:grid-cols-2">
          {props.bank && (
            <div className="text-sm">
              <p className="text-[11px] font-bold tracking-wide text-ink3 uppercase">Pay by bank transfer to</p>
              <dl className="mt-1 space-y-0.5">
                {(
                  [
                    ['Account name', props.bank.accountName],
                    ['Bank', [props.bank.bankName, props.bank.branch].filter(Boolean).join(', ') || null],
                    ['Account number', props.bank.accountNumber],
                    ['IFSC', props.bank.ifsc],
                  ] as [string, string | null][]
                ).map(([label, value]) => (
                  <div key={label} className="flex gap-2">
                    <dt className="w-32 shrink-0 text-ink3">{label}</dt>
                    <dd className="font-medium text-ink tabular-nums">{value ?? <span className="font-normal text-ink3">Not entered yet</span>}</dd>
                  </div>
                ))}
              </dl>
              {props.number && <p className="mt-2 text-ink2">Please quote {props.number} with the payment.</p>}
            </div>
          )}
          {props.notes && props.notes.length > 0 && (
            <div className="text-sm">
              <p className="text-[11px] font-bold tracking-wide text-ink3 uppercase">Notes</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-ink2">
                {props.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {!draft && (
        <footer className="flex items-end justify-between gap-6 border-t border-line pt-10 text-sm">
          <p className="text-ink3">
            {TITLE[kind]} {props.number} · issued {props.facts[0]?.[1] ?? ''}
          </p>
          <div className="text-right">
            <p className="font-semibold text-ink">For {props.supplier.name}</p>
            <p className="mt-10 border-t border-ink3 pt-1 text-ink2">Authorised signatory</p>
          </div>
        </footer>
      )}
    </article>
  )
}

/** "2 Oct 2026" */
export const sheetDay = formatBillingDay
