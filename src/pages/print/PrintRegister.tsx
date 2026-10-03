import { useParams } from 'react-router-dom'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import { fullName, getSchoolRegisters, getSection, getStaff, sectionLabel } from '@/mock'
import { useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useSectionMonthLoader } from '@/data/attendance/office-loaders'
import { buildRegisterGrid, CELL, isSunday, LEGEND } from '@/pages/admin/attendance/registerGrid'
import { DocumentTitle, NothingToPrint, PrintFooter, PrintPage, SchoolHeader, SignatureLine } from './printUi'

/**
 * /print/register/:sectionId/:month — the monthly attendance register, landscape: students × days with the same codes
 * as the console (each day's latest register, holidays as H). An official register, so the wording stays English.
 */
export default function PrintRegisterPage() {
  const { sectionId = '', month = '' } = useParams()
  // Prompt 14: the register from the API (Today places the section's id after a reload).
  const loader = useSectionMonthLoader(sectionId, /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : '', true)
  return (
    <LoadGate loader={loader}>
      <PrintRegister />
    </LoadGate>
  )
}

function PrintRegister() {
  useLiveData()
  const { sectionId = '', month = '' } = useParams()
  const t = useT('print')
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month)
  const section = getSection(sectionId)
  const { roster, days, grid, daily, schoolDay } = buildRegisterGrid(sectionId, valid ? month : '')

  if (!valid || roster.length === 0) return <NothingToPrint description={t('missing.register')} />

  const label = sectionLabel(sectionId)
  const cell = 'border border-ink/25 px-1 py-0.5 text-center'
  const classTeacher = getSchoolRegisters().find((r) => r.sectionId === sectionId)?.classTeacher || (section ? getStaff(section.classTeacherId)?.name : undefined)

  return (
    <PrintPage size="a4-landscape" docTitle={`Attendance register · ${label} · ${formatMonthYear(month)}`} title={`Attendance register · ${label} · ${formatMonthYear(month)}`}>
      <div className="text-[8.5px] leading-snug">
        <div className="text-[11px]">
          <SchoolHeader document="Attendance register" meta={`${label} · ${formatMonthYear(month)}`} compact />
          <DocumentTitle module="att">
            Attendance register · Class {label} · {formatMonthYear(month)}
          </DocumentTitle>
          <p className="mt-1 mb-2 text-center text-[10px] text-ink3">
            {roster.length} students{classTeacher ? ` · Class teacher ${classTeacher}` : ''}
          </p>
        </div>

        <table className="w-full border-collapse">
          <caption className="sr-only">
            Attendance register for {label}, {formatMonthYear(month)}
          </caption>
          <thead>
            <tr className="bg-paper2">
              <th scope="col" className="border border-ink/25 px-1.5 py-1 text-left">
                Student
              </th>
              {days.map((iso) => (
                <th key={iso} scope="col" className={cn(cell, isSunday(iso) && 'bg-line/70 text-ink3')}>
                  <span className="block tabular-nums">{Number(iso.slice(8))}</span>
                  <span className="block font-normal">{formatDate(parseISODate(iso)).slice(0, 2)}</span>
                </th>
              ))}
              {['P', 'A', '%'].map((h) => (
                <th key={h} scope="col" className={cell}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((g) => (
              <tr key={g.student.id}>
                <th scope="row" className="border border-ink/25 px-1.5 py-0.5 text-left font-semibold whitespace-nowrap">
                  <span className="mr-1.5 inline-block w-4 text-right text-ink3 tabular-nums">{g.student.rollNo}</span>
                  {fullName(g.student)}
                </th>
                {g.codes.map((code, i) => (
                  <td key={days[i]} className={cn(cell, isSunday(days[i]) ? 'bg-line/40' : code ? CELL[code] : '')}>
                    {code}
                  </td>
                ))}
                <td className={cn(cell, 'font-semibold tabular-nums')}>{g.present}</td>
                <td className={cn(cell, 'tabular-nums')}>{g.absent}</td>
                <td className={cn(cell, 'font-semibold tabular-nums')}>{g.pct == null ? '—' : `${g.pct}%`}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-paper2 font-bold">
              <th scope="row" className="border border-ink/25 px-1.5 py-1 text-left">
                Present each day
              </th>
              {days.map((iso, i) => (
                <td key={iso} className={cn(cell, 'tabular-nums', isSunday(iso) && 'bg-line/70')}>
                  {schoolDay[i] ? daily[i] : ''}
                </td>
              ))}
              <td colSpan={3} className={cn(cell, 'text-ink3')}>
                of {roster.length}
              </td>
            </tr>
          </tfoot>
        </table>

        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[9px] text-ink2">
          {LEGEND.map(([code, text]) => (
            <span key={code} className="flex items-center gap-1">
              <span aria-hidden className={cn('inline-flex h-4 min-w-5 items-center justify-center rounded-sm border border-ink/20 px-0.5', CELL[code])}>
                {code}
              </span>
              {text}
            </span>
          ))}
          <span className="text-ink3">Each day shows the latest register that day. Leave approved by the class teacher shows as LV.</span>
        </div>

        <div className="mt-10 grid grid-cols-3 gap-8 text-[10px]">
          <SignatureLine role="Class teacher" name={classTeacher} />
          <SignatureLine role="Principal" />
          <SignatureLine role="Inspecting officer" />
        </div>
        <div className="text-[10px]">
          <PrintFooter />
        </div>
      </div>
    </PrintPage>
  )
}
