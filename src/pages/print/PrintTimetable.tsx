import { useParams } from 'react-router-dom'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatDate, formatTime, weekdayName } from '@/lib/format'
import { bellSchedule, getSection, getSectionTimetable, getStaff, lunchBreak, sectionLabel, subjectShort, TODAY } from '@/mock'
import { useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useSectionTimetableLoader } from '@/data/timetable/loaders'
import { DocumentTitle, NothingToPrint, PrintFooter, PrintPage, SchoolHeader } from './printUi'

const DAYS = [1, 2, 3, 4, 5, 6]

/**
 * /print/timetable/:sectionId — the class's week, landscape. Reads the store-backed timetable, so builder edits show.
 * Parent- and teacher-facing, so it follows the active language.
 */
export default function PrintTimetable() {
  const { sectionId = '' } = useParams()
  const loader = useSectionTimetableLoader(sectionId || undefined)
  return (
    <LoadGate loader={loader}>
      <PrintTimetableSheet sectionId={sectionId} />
    </LoadGate>
  )
}

function PrintTimetableSheet({ sectionId }: { sectionId: string }) {
  useLiveData()
  const t = useT('print')
  const c = useT('common')
  const slots = getSectionTimetable(sectionId)
  const section = getSection(sectionId)

  if (!section || slots.length === 0) return <NothingToPrint description={t('missing.timetable')} />

  const label = sectionLabel(sectionId)
  const slotAt = (day: number, period: number) => slots.find((s) => s.day === day && s.period === period)
  const cell = 'border border-ink/25 px-2 py-1.5 align-top'
  // Rooms are stored as "Room 204": the word is translated, the number kept.
  const roomLabel = (room: string) => {
    const m = /^Room\s+(\S+)$/.exec(room)
    return m ? `${t('timetable.room')} ${m[1]}` : room
  }

  return (
    <PrintPage size="a4-landscape" docTitle={`${t('timetable.doc')} ${label}`} title={`${t('timetable.doc')} · ${label}`}>
      <div className="text-[11px] leading-snug">
        <SchoolHeader document={t('timetable.doc')} meta={label} compact />
        <DocumentTitle module="aca">
          {t('timetable.doc')} · {label}
        </DocumentTitle>

        <p className="mt-2 mb-2 flex flex-wrap justify-between gap-2 text-ink3">
          <span>
            {t('timetable.classTeacher')}: <b className="text-ink">{getStaff(section.classTeacherId)?.name ?? '—'}</b> · {roomLabel(section.room)}
          </span>
          <span>
            {t('timetable.effective', { date: formatDate(TODAY, { year: true }) })} · {t('timetable.periods', { count: slots.length })}
          </span>
        </p>

        <table className="w-full table-fixed border-collapse">
          <caption className="sr-only">
            {t('timetable.doc')} · {label}
          </caption>
          <colgroup>
            <col className="w-28" />
            {DAYS.map((d) => (
              <col key={d} />
            ))}
          </colgroup>
          <thead>
            <tr className="bg-paper2">
              <th scope="col" className={`${cell} text-left`}>
                {c('period')}
              </th>
              {DAYS.map((d) => (
                <th key={d} scope="col" className={`${cell} text-left`}>
                  {weekdayName(d, 'long')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bellSchedule.map((b) => (
              <PeriodRow key={b.period} period={b.period} start={b.startTime} end={b.endTime}>
                {DAYS.map((d) => {
                  const slot = slotAt(d, b.period)
                  return (
                    <td key={d} className={cell}>
                      {slot ? (
                        <>
                          <span className="block font-bold">{subjectShort(slot.subjectId)}</span>
                          <span className="block text-[10px] text-ink2">{getStaff(slot.teacherId)?.name}</span>
                          <span className="block text-[10px] text-ink3">{roomLabel(slot.room)}</span>
                        </>
                      ) : (
                        <span className="text-[10px] text-ink3">{t('timetable.free')}</span>
                      )}
                    </td>
                  )
                })}
              </PeriodRow>
            ))}
          </tbody>
        </table>
        <PrintFooter />
      </div>
    </PrintPage>
  )

  function PeriodRow({ period, start, end, children }: { period: number; start: string; end: string; children: React.ReactNode }) {
    return (
      <>
        <tr>
          <th scope="row" className={cn(cell, 'text-left')}>
            <span className="block font-bold">{c('periodN', { n: period })}</span>
            <span className="block text-[10px] font-medium text-ink3">
              {formatTime(start)}–{formatTime(end)}
            </span>
          </th>
          {children}
        </tr>
        {period === lunchBreak.afterPeriod && (
          <tr className="bg-paper2">
            <th scope="row" className={cn(cell, 'text-left')}>
              <span className="block font-bold">{c('lunch')}</span>
              <span className="block text-[10px] font-medium text-ink3">
                {formatTime(lunchBreak.startTime)}–{formatTime(lunchBreak.endTime)}
              </span>
            </th>
            <td colSpan={DAYS.length} className={cn(cell, 'text-center text-[10px] font-semibold tracking-wide uppercase')}>
              {c('lunch')}
            </td>
          </tr>
        )}
      </>
    )
  }
}
