import { useEffect } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { maskAccount } from '@shared/payroll'
import { useT } from '@/i18n'
import { amountInWords, formatDate, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import { getPayslip, getStaff, STAFF_BANK, type LineItem } from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useDataSource } from '@/data/source'
import { usePayslipLoader } from '@/data/payroll/loaders'
import { cachedPayslip } from '@/data/payroll/read'
import { DetailRow, DocumentTitle, NothingToPrint, PrintFooter, PrintPage, SchoolHeader, SignatureLine } from './printUi'

/**
 * /print/payslip/:id — a month's payslip (Priya's August net is ₹75,600). Staff-facing, so it follows the active
 * language. In an API session the payslip comes from the API (Prompt 29): one's own once published, or anyone's for
 * the office; it prints the person as the payslip recorded them and the account's last four digits, never the number.
 */
export default function PrintPayslip() {
  const { id = '' } = useParams()
  const loader = usePayslipLoader(id)
  return (
    <LoadGate loader={loader}>
      <PrintPayslipPage id={id} />
    </LoadGate>
  )
}

function PrintPayslipPage({ id }: { id: string }) {
  useLiveData()
  const t = useT('print')
  const c = useT('common')
  const profile = useDataStore((s) => s.schoolProfile)
  const fromApi = useDataSource() === 'api'
  const slip = getPayslip(id)
  // A real payslip carries the person as they were when it was made; the mock looks them up.
  const real = fromApi ? cachedPayslip(id) : undefined
  const found = slip ? getStaff(slip.staffId) : undefined
  const staff = real
    ? { id: real.staffId, name: real.staffName, employeeId: real.employeeId, designation: real.designation, department: real.department, joiningDate: real.joiningDate }
    : found
  // "Download payslip" opens the page with ?print=1: once the payslip is on the page, the browser's print dialog
  // opens, where it is printed or saved as a PDF.
  const [params] = useSearchParams()
  const ready = Boolean(slip && staff)
  const autoPrint = params.get('print') === '1'
  useEffect(() => {
    if (!ready || !autoPrint) return
    const timer = window.setTimeout(() => window.print(), 400)
    return () => window.clearTimeout(timer)
  }, [ready, autoPrint])

  if (!slip || !staff) return <NothingToPrint description={t('missing.payslip')} />

  const month = formatMonthYear(slip.month)
  const bank = fromApi ? (real?.bank ? { bank: real.bank.bankName, accountNo: maskAccount(real.bank.accountLast4) } : undefined) : STAFF_BANK[staff.id]
  const rows = Math.max(slip.earnings.length, slip.deductions.length)
  const cell = 'border border-ink/25 px-2 py-1'

  return (
    <PrintPage docTitle={t('payslip.doc', { month })} title={`${t('payslip.doc', { month })} · ${staff.name}`}>
      <div className="text-[11.5px] leading-snug">
        <SchoolHeader document={t('payslip.doc', { month })} meta={staff.name} />
        <DocumentTitle module="hr">{t('payslip.doc', { month })}</DocumentTitle>

        <dl className="mt-3 grid grid-cols-2 gap-x-8">
          <DetailRow label={t('payslip.employee')} value={staff.name} strong />
          <DetailRow label={t('payslip.employeeId')} value={staff.employeeId} />
          <DetailRow label={t('payslip.designation')} value={staff.designation} />
          <DetailRow label={t('payslip.department')} value={staff.department} />
          <DetailRow label={t('payslip.joined')} value={formatDate(parseISODate(staff.joiningDate), { year: true })} />
          <DetailRow label={t('payslip.paidOn')} value={slip.paidOn ? formatDate(parseISODate(slip.paidOn), { year: true }) : '—'} />
          {real && real.lopDays > 0 && <DetailRow label={t('payslip.daysPaid')} value={`${real.daysPaid} / ${real.monthDays}`} />}
          {real && real.lopDays > 0 && <DetailRow label={t('payslip.lop')} value={String(real.lopDays)} />}
          <DetailRow label={t('payslip.bank')} value={bank ? `${bank.bank} · ${bank.accountNo}` : '—'} />
        </dl>

        <table className="mt-4 w-full border-collapse">
          <thead>
            <tr className="bg-paper2 text-left">
              <th scope="col" className={cell}>
                {t('payslip.earnings')}
              </th>
              <th scope="col" className={`${cell} w-28 text-right`}>
                {c('amount')}
              </th>
              <th scope="col" className={cell}>
                {t('payslip.deductions')}
              </th>
              <th scope="col" className={`${cell} w-28 text-right`}>
                {c('amount')}
              </th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, i) => (
              <Row key={i} earning={slip.earnings[i]} deduction={slip.deductions[i]} />
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-paper2 font-bold">
              <td className={cell}>{t('payslip.gross')}</td>
              <td className={`${cell} text-right tabular-nums`}>{formatINR(slip.gross)}</td>
              <td className={cell}>{t('payslip.totalDeductions')}</td>
              <td className={`${cell} text-right tabular-nums`}>{formatINR(slip.totalDeductions)}</td>
            </tr>
          </tfoot>
        </table>

        <div className="mt-3 flex items-baseline justify-between gap-6 border border-ink/25 bg-fin-tint px-3 py-2">
          <span className="font-bold">{t('payslip.net')}</span>
          <span className="text-base font-extrabold tabular-nums">{formatINR(slip.net)}</span>
        </div>
        {/* Payslips print the amount in English words in every language (src/lib/format.ts). */}
        <p className="mt-1">
          <span className="text-ink3">{t('payslip.inWords')}: </span>
          <span className="font-semibold italic">{amountInWords(slip.net)}</span>
        </p>

        <div className="mt-12 flex justify-end">
          <SignatureLine role={t('payslip.signature')} name={t('payslip.forSchool', { school: profile.name })} className="w-60" />
        </div>
        <PrintFooter />
      </div>
    </PrintPage>
  )
}

function Row({ earning, deduction }: { earning?: LineItem; deduction?: LineItem }) {
  const cell = 'border border-ink/25 px-2 py-1'
  return (
    <tr>
      <td className={cell}>{earning?.name ?? ''}</td>
      <td className={`${cell} text-right tabular-nums`}>{earning ? formatINR(earning.amount) : ''}</td>
      <td className={cell}>{deduction?.name ?? ''}</td>
      <td className={`${cell} text-right tabular-nums`}>{deduction ? formatINR(deduction.amount) : ''}</td>
    </tr>
  )
}
