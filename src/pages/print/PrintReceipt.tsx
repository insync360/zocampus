import { useParams } from 'react-router-dom'
import { Scissors } from 'lucide-react'
import { useT } from '@/i18n'
import { amountInWords, formatDate, formatINR, formatTime, parseISODate } from '@/lib/format'
import { PAYMENT_MODE_LABEL } from '@/lib/fees'
import { fullName, getFeeAccount, getGuardiansOf, getStudent, sectionLabel, type Payment } from '@/mock'
import { useDataStore } from '@/store'
import { cashierOf } from '@/pages/admin/fees/ReceiptDialog'
import { DetailRow, DocumentTitle, NothingToPrint, PrintPage, SchoolHeader, SignatureLine } from './printUi'

/**
 * /print/receipt/:id — the fee receipt for one payment, as two A5 copies on one A4 (school copy and parent copy)
 * with a dashed cut line. Parent-facing, so it follows the active language.
 */
export default function PrintReceipt() {
  const { id = '' } = useParams()
  const t = useT('print')
  const payment = useDataStore((s) => s.payments.find((p) => p.id === id))
  const student = payment ? getStudent(payment.studentId) : undefined

  if (!payment || !student) return <NothingToPrint description={t('missing.receipt')} />

  return (
    <PrintPage docTitle={`${t('receipt.doc')} ${payment.receiptNo}`} title={`${t('receipt.doc')} · ${payment.receiptNo}`}>
      <div className="flex flex-col gap-4 text-[11.5px] leading-snug">
        <Copy payment={payment} copyLabel={t('receipt.copy.school')} />
        <div className="flex items-center gap-2 text-[10px] text-ink3">
          <Scissors className="size-3" aria-hidden />
          <span className="flex-1 border-t border-dashed border-ink/40" />
          <span>{t('receipt.cut')}</span>
          <span className="flex-1 border-t border-dashed border-ink/40" />
        </div>
        <Copy payment={payment} copyLabel={t('receipt.copy.parent')} />
      </div>
    </PrintPage>
  )
}

/** One A5 receipt. Both copies are identical apart from the label. */
function Copy({ payment, copyLabel }: { payment: Payment; copyLabel: string }) {
  const t = useT('print')
  const c = useT('common')
  const student = getStudent(payment.studentId)!
  const guardian = getGuardiansOf(student.id)[0]
  const account = getFeeAccount(student.id)
  const cell = 'border border-ink/25 px-2 py-1'

  // Particulars: one line per instalment when the amounts add up to what was paid, otherwise a single line.
  const parts = payment.head.split(', ').map((name) => ({ name, amount: account?.instalments.find((i) => i.name === name.replace(' (part)', ''))?.amount }))
  const itemised = parts.length > 1 && parts.every((p) => p.amount != null) && parts.reduce((s, p) => s + (p.amount ?? 0), 0) === payment.amount
  const rows = itemised ? parts.map((p) => ({ label: p.name, amount: p.amount ?? 0 })) : [{ label: t('receipt.line', { head: payment.head }), amount: payment.amount }]

  return (
    <section aria-label={copyLabel} className="break-inside-avoid border border-line p-5">
      <p className="mb-1 text-right text-[10px] font-bold tracking-wide text-ink3 uppercase">{copyLabel}</p>
      <SchoolHeader document={t('receipt.doc')} meta={payment.receiptNo} compact />
      <DocumentTitle module="fin">{t('receipt.doc')}</DocumentTitle>

      <dl className="mt-3 grid grid-cols-2 gap-x-6">
        <DetailRow label={t('receipt.no')} value={payment.receiptNo} strong />
        <DetailRow label={c('date')} value={`${formatDate(parseISODate(payment.date), { year: true })}${payment.time ? `, ${formatTime(payment.time)}` : ''}`} />
        <DetailRow label={c('student')} value={fullName(student)} strong />
        <DetailRow label={c('class')} value={`${sectionLabel(student.sectionId)} · ${c('rollNo', { roll: student.rollNo })}`} />
        <DetailRow label={t('receipt.admissionNo')} value={student.admissionNo} />
        <DetailRow label={t('receipt.parent')} value={guardian?.name ?? '—'} />
      </dl>

      <table className="mt-3 w-full border-collapse">
        <thead>
          <tr className="bg-paper2 text-left">
            <th scope="col" className={cell}>
              {t('receipt.particulars')}
            </th>
            <th scope="col" className={`${cell} w-32 text-right`}>
              {c('amount')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td className={cell}>{r.label}</td>
              <td className={`${cell} text-right tabular-nums`}>{formatINR(r.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-bold">
            <td className={cell}>{t('receipt.total')}</td>
            <td className={`${cell} text-right tabular-nums`}>{formatINR(payment.amount)}</td>
          </tr>
        </tfoot>
      </table>

      {/* Receipts print the amount in English words in every language (src/lib/format.ts). */}
      <p className="mt-1.5">
        <span className="text-ink3">{t('receipt.inWords')}: </span>
        <span className="font-semibold italic">{amountInWords(payment.amount)}</span>
      </p>

      <dl className="mt-2 grid grid-cols-2 gap-x-6">
        <DetailRow label={t('receipt.mode')} value={PAYMENT_MODE_LABEL[payment.mode]} />
        <DetailRow label={t('receipt.receivedBy')} value={cashierOf(payment)} />
        {payment.reference && <DetailRow label={t('receipt.ref')} value={payment.reference} />}
        {account && <DetailRow label={t('receipt.balance')} value={formatINR(account.due)} />}
      </dl>

      <div className="mt-6 flex items-end justify-between gap-6">
        <p className="text-[10px] text-ink3">{t('computerGenerated')}</p>
        <SignatureLine role={t('receipt.signature')} className="w-40" />
      </div>
    </section>
  )
}
