import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FileSpreadsheet, FileText } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import { fullName, getRegisterSections, HISTORY_DAYS, sectionLabel } from '@/mock'
import { useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { isApiSource } from '@/data/source'
import { useSectionMonthLoader, yearStartOf } from '@/data/attendance/office-loaders'
import { attendanceToday } from '@/data/attendance/today'
import { EmptyState, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { buildRegisterGrid, CELL, isSunday, LEGEND } from './registerGrid'

/** The register's months: the demo's history (or, signed in, the academic year) up to this month. */
const firstMonth = () => (isApiSource() ? yearStartOf(attendanceToday()) : HISTORY_DAYS[0]).slice(0, 7)
function monthsBetween(from: string, to: string) {
  const out: string[] = []
  const [y, m] = from.split('-').map(Number)
  for (let d = new Date(y, m - 1, 1); ; d.setMonth(d.getMonth() + 1)) {
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    out.push(key)
    if (key >= to) break
  }
  return out
}

/** Students × days for a section and month, from the daily view (each day's latest register, as parents see it). */
export function MonthlyRegisterTab() {
  useLiveData()
  const navigate = useNavigate()
  const today = attendanceToday()
  const thisMonth = today.slice(0, 7)
  // Highest class first, so the register opens on 10-A.
  const withStudents = getRegisterSections()
  const [sectionId, setSectionId] = useState(withStudents[0]?.id ?? '')
  const [month, setMonth] = useState(thisMonth)
  const loader = useSectionMonthLoader(sectionId, month)
  const label = sectionLabel(sectionId)

  // The same grid the print view renders (/print/register/:sectionId/:month).
  const { roster, days, grid, daily, schoolDay } = buildRegisterGrid(sectionId, month)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={sectionId} onValueChange={setSectionId}>
          <SelectTrigger aria-label="Section" className="w-40 bg-paper">
            <span className="text-ink3">Section:</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {withStudents.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger aria-label="Month" className="w-52 bg-paper">
            <span className="text-ink3">Month:</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {monthsBetween(firstMonth(), thisMonth).map((mo) => (
              <SelectItem key={mo} value={mo}>
                {formatMonthYear(mo)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" onClick={() => navigate(`/print/register/${sectionId}/${month}`)}>
            <FileText />
            Export PDF
          </Button>
          <Button variant="outline" onClick={() => toast.success('Register exported', { description: `attendance-${label}-${month}.xlsx · ${roster.length} students` })}>
            <FileSpreadsheet />
            Export Excel
          </Button>
        </div>
      </div>

      <LoadGate loader={loader}>
      {roster.length === 0 ? (
        <EmptyState
          module="att"
          title="No students in this section"
          description="Add the class list in Students to keep a register here."
          action={{ label: 'Add student', onClick: () => navigate('/admin/students?add=1') }}
        />
      ) : (
        <>
          <div className="max-h-[560px] overflow-auto rounded-card border border-line bg-paper">
            <table className="border-separate border-spacing-0 text-xs" aria-label={`Attendance register, ${label}, ${formatMonthYear(month)}`}>
              <thead>
                <tr>
                  <th scope="col" className="sticky top-0 left-0 z-30 min-w-52 bg-paper2 px-3 py-2 text-left font-bold text-ink2 shadow-[inset_-1px_-1px_0_var(--color-line)]">
                    Student
                  </th>
                  {days.map((iso) => (
                    <th
                      key={iso}
                      scope="col"
                      title={formatDate(parseISODate(iso))}
                      className={cn(
                        'sticky top-0 z-20 w-8 min-w-8 px-0 py-2 text-center font-semibold shadow-[inset_0_-1px_0_var(--color-line)]',
                        isSunday(iso) ? 'bg-line/70 text-ink3' : 'bg-paper2 text-ink2',
                        iso === today && 'text-role',
                      )}
                    >
                      <span className="block tabular-nums">{Number(iso.slice(8))}</span>
                      <span className="block text-[10px] font-normal">{formatDate(parseISODate(iso)).slice(0, 2)}</span>
                    </th>
                  ))}
                  {['Present', 'Absent', '%'].map((h) => (
                    <th key={h} scope="col" className="sticky top-0 z-20 bg-paper2 px-2 py-2 text-right font-bold text-ink2 shadow-[inset_0_-1px_0_var(--color-line)]">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.map((g) => (
                  <tr key={g.student.id}>
                    <th scope="row" className="sticky left-0 z-10 bg-paper px-3 py-1.5 text-left font-semibold whitespace-nowrap text-ink shadow-[inset_-1px_-1px_0_var(--color-line)]">
                      <span className="mr-2 inline-block w-5 text-right text-ink3 tabular-nums">{g.student.rollNo}</span>
                      {fullName(g.student)}
                    </th>
                    {g.codes.map((c, i) => (
                      <td
                        key={days[i]}
                        className={cn('h-8 px-0 text-center shadow-[inset_0_-1px_0_var(--color-line)]', isSunday(days[i]) ? 'bg-line/40' : c ? CELL[c] : '', days[i] === today && 'ring-1 ring-role/40 ring-inset')}
                      >
                        {c}
                      </td>
                    ))}
                    <td className="px-2 text-right font-semibold text-ink tabular-nums shadow-[inset_0_-1px_0_var(--color-line)]">{g.present}</td>
                    <td className="px-2 text-right text-ink2 tabular-nums shadow-[inset_0_-1px_0_var(--color-line)]">{g.absent}</td>
                    <td className="px-2 text-right font-semibold text-ink tabular-nums shadow-[inset_0_-1px_0_var(--color-line)]">{g.pct == null ? '—' : `${g.pct}%`}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" className="sticky bottom-0 left-0 z-30 bg-paper2 px-3 py-2 text-left font-bold text-ink shadow-[inset_-1px_1px_0_var(--color-line)]">
                    Present each day
                  </th>
                  {days.map((iso, i) => (
                    <td key={iso} className={cn('sticky bottom-0 z-20 px-0 py-2 text-center font-bold tabular-nums shadow-[inset_0_1px_0_var(--color-line)]', isSunday(iso) ? 'bg-line/70' : 'bg-paper2', 'text-ink')}>
                      {schoolDay[i] ? daily[i] : ''}
                    </td>
                  ))}
                  <td colSpan={3} className="sticky bottom-0 z-20 bg-paper2 px-2 py-2 text-right text-ink3 shadow-[inset_0_1px_0_var(--color-line)]">
                    of {roster.length}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink2" aria-label="Legend">
            {LEGEND.map(([c, l]) => (
              <li key={c} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('inline-flex h-5 min-w-7 items-center justify-center rounded px-1 text-[10px]', CELL[c])}>
                  {c}
                </span>
                {l}
              </li>
            ))}
            <li className="flex items-center gap-1.5">
              <span aria-hidden className="inline-block h-5 w-7 rounded bg-line/70" />
              Sunday
            </li>
            <li className="text-ink3">Each day shows the latest register that day, as parents see it. Leave approved by the class teacher shows as LV.</li>
          </ul>
        </>
      )}
      </LoadGate>
    </div>
  )
}
