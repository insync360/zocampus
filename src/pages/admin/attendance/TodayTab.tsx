import { useState } from 'react'
import { BellRing } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatNumber, formatTime, pct } from '@/lib/format'
import {
  fullName,
  getCurrentPeriod,
  getPeriodRegister,
  getSchoolRegisters,
  getStaff,
  getTodayAbsentees,
  sectionLabel,
  subjectShort,
  getSectionTimetable,
  getSubstitution,
  type SchoolRegisterRow,
} from '@/mock'
import { parseISODate } from '@/lib/format'
import { attendanceToday } from '@/data/attendance/today'
import { useLiveData } from '@/store'
import { ConfirmDialog, EmptyState, SectionCard, StatTileLight, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

const band = (f: number): StatusKey => (f >= 0.9 ? 'good' : f >= 0.75 ? 'warn' : 'bad')

interface TodayTabProps {
  unmarkedOnly: boolean
  onUnmarkedOnly: (on: boolean) => void
  /** Opens the register panel (period undefined = the morning register). */
  onOpen: (sectionId: string, period?: number) => void
}

/** Today: school summary, a card per sample section (with the period in progress), and compact cards for the rest. */
export function TodayTab({ unmarkedOnly, onUnmarkedOnly, onOpen }: TodayTabProps) {
  useLiveData()
  const [notifyOpen, setNotifyOpen] = useState(false)
  const registers = getSchoolRegisters()
  const marked = registers.filter((r) => r.present != null)
  const unmarked = registers.filter((r) => r.present == null)
  const present = marked.reduce((s, r) => s + (r.present ?? 0), 0)
  const total = marked.reduce((s, r) => s + r.total, 0)
  const absentees = getTodayAbsentees()
  const now = getCurrentPeriod()
  const nowPeriod = typeof now === 'number' ? now : undefined

  // Sections whose students are on School OS get a card; sections still on paper (head counts) a compact tile.
  const show = (r: SchoolRegisterRow) => !unmarkedOnly || r.present == null
  const sampleRows = registers.filter((r) => r.onSchoolOs && show(r))
  const otherRows = registers.filter((r) => !r.onSchoolOs && show(r))

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]">
        <StatTileLight module="att" label="School attendance" value={total ? pct(present / total) : '—'} sub={`${formatNumber(present)} of ${formatNumber(total)} in marked sections`} />
        <StatTileLight
          module="att"
          label="Sections marked"
          value={`${marked.length} of ${registers.length}`}
          sub={unmarked.length ? `Not marked: ${unmarked.map((r) => r.label).join(', ')}` : 'All registers in'}
          onClick={() => onUnmarkedOnly(!unmarkedOnly)}
        />
        <section aria-label="Absent today" className="flex min-w-0 flex-col gap-2 rounded-card bg-bad/[0.04] p-4 ring-1 ring-line ring-inset">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink2">Absent today · sections on School OS</span>
            <Button size="sm" variant="outline" className="bg-paper" disabled={!absentees.length} onClick={() => setNotifyOpen(true)}>
              <BellRing />
              Notify parents again
            </Button>
          </div>
          <span className="text-2xl leading-tight font-extrabold text-ink tabular-nums">{absentees.length}</span>
          <span className="line-clamp-2 text-xs text-ink3">
            {absentees.length
              ? absentees
                  .slice(0, 6)
                  .map((a) => `${fullName(a.student)} (${sectionLabel(a.student.sectionId)}${a.period ? ` · P${a.period}` : ''})`)
                  .join(', ') + (absentees.length > 6 ? ` +${absentees.length - 6} more` : '')
              : 'Nobody is absent in the registers marked so far.'}
          </span>
        </section>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-ink">Sections</h2>
        <button
          type="button"
          aria-pressed={unmarkedOnly}
          onClick={() => onUnmarkedOnly(!unmarkedOnly)}
          className={cn(
            'inline-flex h-9 cursor-pointer items-center gap-2 rounded-control border px-3 text-sm font-semibold',
            unmarkedOnly ? 'border-role bg-role-tint text-role' : 'border-line bg-paper text-ink2 hover:bg-paper2',
          )}
        >
          <span aria-hidden className={cn('size-2 rounded-full', unmarkedOnly ? 'bg-role' : 'bg-line')} />
          Not marked only{unmarked.length ? ` (${unmarked.length})` : ''}
        </button>
      </div>

      {sampleRows.length === 0 && otherRows.length === 0 && (
        <EmptyState module="att" title="Every register is marked" description={`All ${registers.length} sections have today's morning register. Turn off the filter to see them.`} action={{ label: 'Show all sections', onClick: () => onUnmarkedOnly(false) }} />
      )}

      {sampleRows.length > 0 && (
        <div className="grid grid-cols-2 gap-4">
          {sampleRows.map((r) => (
            <SampleCard key={r.sectionId} row={r} nowPeriod={nowPeriod} onOpen={onOpen} />
          ))}
        </div>
      )}

      {otherRows.length > 0 && (
        <SectionCard title="Rest of the school" aside={`${otherRows.length} sections · morning register`}>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2 p-4">
            {otherRows.map((r) => (
              <li key={r.sectionId}>
                <button
                  type="button"
                  onClick={() => onOpen(r.sectionId)}
                  aria-label={`${r.label}: ${r.present == null ? 'not marked, mark now' : `${r.present} of ${r.total} present`}`}
                  className={cn(
                    'flex w-full cursor-pointer flex-col gap-0.5 rounded-control border px-3 py-2 text-left hover:bg-paper2',
                    r.present == null ? 'border-bad/40 bg-bad/[0.06]' : 'border-line bg-paper',
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-ink">{r.label}</span>
                    {r.present == null ? <span className="text-xs font-semibold text-bad">Not marked</span> : <span className="text-xs text-ink2 tabular-nums">{pct(r.present / r.total, 0)}</span>}
                  </span>
                  <span className="text-xs text-ink3 tabular-nums">
                    {r.present == null ? `${r.total} students · Mark now` : `${r.present}/${r.total}${r.markedAt ? ` · ${formatTime(r.markedAt)}` : ''}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      <ConfirmDialog
        open={notifyOpen}
        onOpenChange={setNotifyOpen}
        title="Notify parents again?"
        description={`A reminder goes to the parents of ${absentees.length} absent ${absentees.length === 1 ? 'student' : 'students'} by app and WhatsApp, asking them to confirm the reason.`}
        confirmLabel="Notify parents"
        onConfirm={() => toast.success('Parents notified again', { description: `${absentees.length} ${absentees.length === 1 ? 'family' : 'families'} · app and WhatsApp` })}
      />
    </div>
  )
}

function SampleCard({ row, nowPeriod, onOpen }: { row: SchoolRegisterRow; nowPeriod?: number; onOpen: (sectionId: string, period?: number) => void }) {
  const today = attendanceToday()
  const absentees = getTodayAbsentees().filter((a) => a.student.sectionId === row.sectionId)
  const slot = nowPeriod ? getSectionTimetable(row.sectionId).find((t) => t.day === parseISODate(today).getDay() && t.period === nowPeriod) : undefined
  const sub = slot ? getSubstitution(today, row.sectionId, slot.period) : undefined
  const periodReg = slot ? getPeriodRegister(row.sectionId, nowPeriod) : undefined
  const isMarked = row.present != null
  const f = isMarked ? row.present! / row.total : 0

  return (
    <article className={cn('flex flex-col gap-3 rounded-card border bg-paper p-5', isMarked ? 'border-line' : 'border-bad/40')}>
      <header className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-xl font-extrabold text-ink">{row.label}</h3>
          <p className="text-xs text-ink3">Class teacher {row.classTeacher}</p>
        </div>
        {isMarked ? (
          <StatusPill variant={band(f)}>{pct(f)}</StatusPill>
        ) : (
          <StatusPill variant="bad">Not marked</StatusPill>
        )}
      </header>

      {isMarked ? (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-3xl font-extrabold text-ink tabular-nums">
            {row.present}
            <span className="text-lg font-semibold text-ink3">/{row.total}</span>
          </span>
          <span className="text-sm text-ink2">
            Morning register · {row.markedBy}
            {row.markedAt ? ` · ${formatTime(row.markedAt)}` : ''}
          </span>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 rounded-control bg-bad/[0.06] px-3 py-2">
          <span className="text-sm font-semibold text-ink">Morning register not marked · {row.total} students</span>
          <Button size="sm" onClick={() => onOpen(row.sectionId)}>
            Mark now
          </Button>
        </div>
      )}

      <p className="text-sm text-ink2">
        {absentees.length ? `Absent: ${absentees.map((a) => `${a.student.firstName} ${a.student.lastName[0]}.${a.period ? ` (P${a.period})` : ''}`).join(', ')}` : 'Nobody absent'}
      </p>

      {slot && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2">
          <span className="text-sm">
            <span className="rounded-full bg-role px-2 py-0.5 text-[11px] font-bold text-white">Now</span>{' '}
            <span className="font-semibold text-ink">
              Period {nowPeriod} · {subjectShort(slot.subjectId)}
            </span>{' '}
            <span className="text-ink3">· {sub ? `Sub: ${getStaff(sub.substituteId)?.name}` : getStaff(slot.teacherId)?.name}</span>
          </span>
          {periodReg ? (
            <button type="button" onClick={() => onOpen(row.sectionId, nowPeriod)} className="cursor-pointer rounded-full" aria-label={`Period ${nowPeriod} register marked, ${periodReg.present} of ${periodReg.total}. Open it`}>
              <StatusPill variant="good" size="sm">
                Marked · {periodReg.present}/{periodReg.total}
                {periodReg.markedAt ? ` · ${formatTime(periodReg.markedAt)}` : ''}
              </StatusPill>
            </button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => onOpen(row.sectionId, nowPeriod)}>
              Mark now
            </Button>
          )}
        </div>
      )}

      {isMarked && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => onOpen(row.sectionId)}>
          Open morning register
        </Button>
      )}
    </article>
  )
}
