import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { startingStatus } from '@shared/attendance'
import { CheckCheck, Hand, Keyboard, Pencil, Search, StickyNote } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateLong, formatTime, parseISODate } from '@/lib/format'
import { useIsPhone } from '@/lib/responsive'
import { translate, useT, type Key, type TFunction } from '@/i18n'
import {
  fullName,
  getApprovedLeave,
  getCorrections,
  getPendingSubmission,
  getPeriodRegister,
  getPeriodSlot,
  getRegisterRecords,
  getSection,
  getStaff,
  getRegisterStudents,
  NOW_TIME,
  sectionLabel,
  subjectShort,
  type AttendanceStatus,
  type Student,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { newIdempotencyKey } from '@/lib/api'
import { LoadGate } from '@/data/LoadGate'
import { actionErrorMessage } from '@/data/people/actions'
import { useAttendanceActions } from '@/data/attendance/actions'
import { attendanceKeys, useMarkRegisterLoader, useRegisterMissing } from '@/data/attendance/loaders'
import { isAlreadySubmitted } from '@/data/attendance/queue'
import { attendanceToday } from '@/data/attendance/today'
import { slotKey, useAttendanceCache } from '@/store/attendanceCache'
import { Avatar, DataTable, Dialog, EmptyState, PageHeader, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useYearWriteBlock } from '@/data/years/mode'
import { YearLockHint } from '@/components/app'

export type MarkStatus = Exclude<AttendanceStatus, 'holiday'>

const statusLabel = (key: MarkStatus) => translate('teacher', `mark.status.${key}`)

/**
 * Shared with the console's register panel (/admin/attendance), so both mark the same way. The short codes match the
 * Latin hotkeys in every language; `label` is read when used, so it follows the active language (English in the console).
 */
export const STATUSES: { key: MarkStatus; short: string; readonly label: string; hotkey: string; active: string; tint: string }[] = [
  { key: 'present', short: 'P', get label() { return statusLabel('present') }, hotkey: 'p', active: 'bg-good text-white', tint: 'bg-good/[0.05]' },
  { key: 'absent', short: 'A', get label() { return statusLabel('absent') }, hotkey: 'a', active: 'bg-bad text-white', tint: 'bg-bad/[0.08]' },
  { key: 'late', short: 'L', get label() { return statusLabel('late') }, hotkey: 'l', active: 'bg-warn text-white', tint: 'bg-warn/[0.08]' },
  { key: 'halfday', short: 'HD', get label() { return statusLabel('halfday') }, hotkey: 'h', active: 'bg-warn/75 text-white', tint: 'bg-warn/[0.05]' },
  { key: 'leave', short: 'LV', get label() { return statusLabel('leave') }, hotkey: 'v', active: 'bg-stu text-white', tint: 'bg-stu/[0.06]' },
]
export const META = Object.fromEntries(STATUSES.map((s) => [s.key, s])) as Record<MarkStatus, (typeof STATUSES)[number]>
export const HOTKEYS = Object.fromEntries(STATUSES.map((s) => [s.hotkey, s.key])) as Record<string, MarkStatus>
/** The reason is stored in English with the correction (the console's audit reads it) and shown translated. */
const REASONS: { value: string; key: Key<'teacher'> }[] = [
  { value: 'Marked wrongly', key: 'mark.reason.wrong' },
  { value: 'Student arrived late', key: 'mark.reason.late' },
  { value: 'Other', key: 'mark.reason.other' },
]
const reasonLabel = (t: TFunction<'teacher'>, value: string) => {
  const known = REASONS.find((r) => r.value === value)
  return known ? t(known.key) : value
}
/** Parents pick a student leave reason from a fixed list (ApplyLeavePanel); anything else is free text, shown as written. */
const LEAVE_REASONS: Record<string, Key<'teacher'>> = {
  Sick: 'leaveReason.sick',
  'Family function': 'leaveReason.family',
  Travel: 'leaveReason.travel',
  Other: 'leaveReason.other',
}
const asMark = (s: AttendanceStatus): MarkStatus => (s === 'holiday' ? 'present' : s)
/** What a tap cycles through on a phone. Half day and leave come from a press and hold. */
const TAP_CYCLE: MarkStatus[] = ['present', 'absent', 'late']

/** /staff/attendance/mark/:sectionId?period=n[&date=YYYY-MM-DD] */
export default function MarkAttendance() {
  useLiveData()
  const { sectionId = '' } = useParams()
  const [params] = useSearchParams()
  const user = useSession((s) => s.currentUser)
  const period = Number(params.get('period')) || undefined
  const dateParam = params.get('date')
  const date = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : attendanceToday()
  // A different register gets fresh local state.
  return <LoadedRegister key={`${sectionId}|${date}|${period ?? 'day'}`} sectionId={sectionId} date={date} period={period} userId={user?.id ?? ''} />
}

/** Prompt 13: in an API session the register loads first; one the API refuses or doesn't have shows "not found". */
function LoadedRegister(props: { sectionId: string; date: string; period?: number; userId: string }) {
  const loader = useMarkRegisterLoader(props.sectionId, props.date, props.period)
  const missing = useRegisterMissing(props.sectionId, props.date, props.period)
  // Fresh local state when the register itself changes (someone else's submission won, or a saved one was sent).
  const slot = slotKey(props.sectionId, props.date, props.period)
  const version = useAttendanceCache((s) => s.registers[slot]?.apiId ?? (s.pending[slot] ? 'pending' : 'new'))
  return <LoadGate loader={loader}>{missing ? <RegisterNotFound /> : <MarkRegister key={version} {...props} />}</LoadGate>
}

function RegisterNotFound() {
  const navigate = useNavigate()
  const t = useT('teacher')
  return <EmptyState module="att" title={t('mark.notFoundTitle')} description={t('mark.notFoundDesc')} action={{ label: t('backToToday'), onClick: () => navigate('/staff') }} />
}

function MarkRegister({ sectionId, date, period, userId }: { sectionId: string; date: string; period?: number; userId: string }) {
  const yearLock = useYearWriteBlock()
  const navigate = useNavigate()
  const t = useT('teacher')
  const c = useT('common')
  const { submitAttendance, correctAttendance } = useAttendanceActions()
  const queryClient = useQueryClient()
  const tableRef = useRef<HTMLDivElement>(null)

  const section = getSection(sectionId)
  const roster = getRegisterStudents(sectionId, date, period)
  const existing = getRegisterRecords(sectionId, date, period)
  const submitted = existing.size > 0
  const register = getPeriodRegister(sectionId, period, date)
  const corrections = getCorrections(sectionId, date, period)
  // Submitted on this phone while offline, not sent yet (Prompt 13).
  const pending = getPendingSubmission(sectionId, date, period)
  // The live timetable (with the day's substitute), so timetable edits reach the header.
  const slot = period ? getPeriodSlot(sectionId, date, period) : undefined
  const markerId = register?.markedBy ?? slot?.teacherId ?? section?.classTeacherId
  const isToday = date === attendanceToday()

  // A new period register starts from the morning register, as the console's does: students absent or on leave this
  // morning start that way, so submitting it unchanged doesn't hide their absence from parents (who see the latest register).
  const morning = period && !submitted ? getRegisterRecords(sectionId, date) : undefined
  const absentThisMorning = (id: string) => morning?.get(id)?.status === 'absent'
  // The same rule as the API's pre-fill (shared/attendance.ts): this register's mark, then approved leave, then the
  // morning's absence or leave carried into a period register, then present.
  const startFor = (s: Student): MarkStatus => {
    const rec = existing.get(s.id)
    const am = morning?.get(s.id)?.status
    return startingStatus({
      existing: rec ? asMark(rec.status) : undefined,
      onLeave: Boolean(getApprovedLeave(s.id, date)),
      morning: am ? asMark(am) : undefined,
      period: period ?? null,
    }).status
  }
  const initial = () => Object.fromEntries(roster.map((s) => [s.id, startFor(s)])) as Record<string, MarkStatus>
  const carried = roster.filter((s) => absentThisMorning(s.id)).length

  const [statuses, setStatuses] = useState<Record<string, MarkStatus>>(initial)
  const [editing, setEditing] = useState(false)
  const [reasonOpen, setReasonOpen] = useState(false)
  const [reason, setReason] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [holdTarget, setHoldTarget] = useState<Student | null>(null)
  // One key per opening of the register: a resend of this submission (the offline queue) can't make a second one.
  const [submissionKey] = useState(newIdempotencyKey)
  const [saving, setSaving] = useState(false)
  // A second tap in the same moment must not send twice (state updates land after the first one starts).
  const inFlight = useRef(false)
  // One key per editing session: a correction resent after a lost answer applies once.
  const [correctionKey, setCorrectionKey] = useState(newIdempotencyKey)
  const editable = !submitted || editing
  const phone = useIsPhone()
  const holdTimer = useRef<number | null>(null)
  const held = useRef(false)

  const q = query.trim().toLowerCase()
  const rows = roster.filter((s) => !q || fullName(s).toLowerCase().includes(q) || String(s.rollNo).startsWith(q))
  const count = (k: MarkStatus) => roster.filter((s) => statuses[s.id] === k).length
  const absentees = roster.filter((s) => statuses[s.id] === 'absent')

  function focusRow(i: number) {
    if (!rows.length) return
    const idx = Math.max(0, Math.min(rows.length - 1, i))
    const row = tableRef.current?.querySelector<HTMLElement>(`tr[data-row-index="${idx}"]`)
    // Scroll ourselves so the row's scroll margin keeps it clear of the sticky footer.
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }

  // Ready for keyboard marking as soon as the register opens (or editing starts).
  useEffect(() => {
    if (editable) focusRow(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable])

  function setStatus(id: string, status: MarkStatus) {
    if (editable) setStatuses((prev) => ({ ...prev, [id]: status }))
  }

  // Phones (Prompt 34): tap a row to cycle Present → Absent → Late, press and hold for half day or leave.
  function cycleStatus(id: string) {
    const i = TAP_CYCLE.indexOf(statuses[id])
    setStatus(id, TAP_CYCLE[(i + 1) % TAP_CYCLE.length])
  }

  function startHold(student: Student) {
    if (!editable) return
    held.current = false
    holdTimer.current = window.setTimeout(() => {
      held.current = true
      setHoldTarget(student)
    }, 500)
  }

  function endHold() {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current)
      holdTimer.current = null
    }
  }

  function onRowKeyDown(e: KeyboardEvent<HTMLTableRowElement>, row: Student, index: number) {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault()
      focusRow(index + 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusRow(index - 1)
    } else {
      const status = HOTKEYS[e.key.toLowerCase()]
      if (status && editable) {
        e.preventDefault()
        setStatus(row.id, status)
      }
    }
  }

  function markAllPresent() {
    setStatuses((prev) => Object.fromEntries(roster.map((s) => [s.id, prev[s.id] === 'leave' ? 'leave' : 'present'])) as Record<string, MarkStatus>)
    toast.info(t('mark.allPresentToast'), { description: t('mark.allPresentToastDesc') })
  }

  async function confirmSubmit() {
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    try {
      const outcome = await submitAttendance({
        sectionId,
        date,
        period,
        statuses: Object.fromEntries(roster.map((s) => [s.id, statuses[s.id]])),
        key: submissionKey,
        markedAt: NOW_TIME,
        markedBy: userId,
        label: `${sectionLabel(sectionId)} · ${period ? c('periodN', { n: period }) : t('dailyRegister')}`,
      })
      setConfirmOpen(false)
      if (outcome === 'queued') {
        toast.info(t('mark.queued'), { description: t('mark.queuedDesc') })
      } else {
        const n = absentees.length
        toast.success(t('mark.done'), {
          description: n ? t('mark.doneNotified', { count: n }) : t('mark.doneAll', { count: roster.length }),
        })
      }
      navigate('/staff')
    } catch (error) {
      if (isAlreadySubmitted(error)) {
        // Someone else's submission won: show theirs.
        const details = (error.details ?? {}) as { markedBy?: string; markedAt?: string }
        setConfirmOpen(false)
        toast.error(t('mark.alreadySubmitted', { name: details.markedBy ?? t('mark.theTeacher'), time: details.markedAt ? formatTime(details.markedAt) : '—' }))
        void queryClient.invalidateQueries({ queryKey: attendanceKeys.all })
      } else {
        toast.error(t('mark.submitFailed'), { description: actionErrorMessage(error) })
      }
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  async function saveCorrections() {
    const changed = roster.filter((s) => {
      const rec = existing.get(s.id)
      return rec && asMark(rec.status) !== statuses[s.id]
    })
    if (!changed.length) {
      toast.info(t('mark.noChanges'))
      setEditing(false)
      setReason(null)
      return
    }
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    try {
      await correctAttendance({
        sectionId,
        date,
        period,
        reason: reason ?? 'Other',
        changed: Object.fromEntries(changed.map((s) => [s.id, statuses[s.id]])),
        by: userId,
        key: correctionKey,
      })
      toast.success(t('mark.changesSaved'), { description: `${t('mark.changes', { count: changed.length })} · ${reasonLabel(t, reason ?? '')}` })
      setEditing(false)
      setReason(null)
    } catch (error) {
      toast.error(t('mark.correctFailed'), { description: actionErrorMessage(error) })
      // The next save is a new request, checked against the register as it now is on the server (an earlier save
      // may have gone through with its answer lost).
      setCorrectionKey(newIdempotencyKey())
      void queryClient.invalidateQueries({ queryKey: attendanceKeys.all })
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  function cancelEdit() {
    setStatuses(initial())
    setEditing(false)
    setReason(null)
  }

  if (!section || roster.length === 0) {
    return (
      <EmptyState
        module="att"
        title={t('mark.notFoundTitle')}
        description={t('mark.notFoundDesc')}
        action={{ label: t('backToToday'), onClick: () => navigate('/staff') }}
      />
    )
  }

  const title = `${sectionLabel(sectionId)}${slot ? ` · ${subjectShort(slot.subjectId)}` : ''} · ${period ? c('periodN', { n: period }) : t('dailyRegister')}`
  const markerName = getStaff(markerId ?? '')?.name ?? register?.markedByName ?? t('mark.theTeacher')
  const subtitle = [
    formatDateLong(parseISODate(date)),
    slot && `${formatTime(slot.startTime)}–${formatTime(slot.endTime)}`,
    submitted && (register?.markedAt ? t('mark.submittedByAt', { name: markerName, time: formatTime(register.markedAt) }) : t('mark.submittedBy', { name: markerName })),
  ]
    .filter(Boolean)
    .join(' · ')

  const columns: Column<Student>[] = [
    { id: 'roll', header: c('roll'), width: '72px', align: 'right', hideable: false, cell: (s) => <span className="font-semibold text-ink2 tabular-nums">{s.rollNo}</span> },
    {
      id: 'student',
      header: c('student'),
      hideable: false,
      cell: (s) => {
        const leave = getApprovedLeave(s.id, date)
        const leaveReason = leave ? (LEAVE_REASONS[leave.reason] ? t(LEAVE_REASONS[leave.reason]) : leave.reason) : ''
        return (
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <Avatar name={fullName(s)} size="sm" />
            <span className="font-semibold text-ink">{fullName(s)}</span>
            {absentThisMorning(s.id) && <span className="text-xs text-ink3">{t('mark.absentMorning')}</span>}
            {leave && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex text-stu" aria-label={t('mark.leaveNote', { reason: leaveReason })}>
                    <StickyNote className="size-4" aria-hidden />
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {t('mark.leaveNote', { reason: leaveReason })}
                  {leave.note ? ` · ${leave.note}` : ''}
                </TooltipContent>
              </Tooltip>
            )}
          </span>
        )
      },
    },
    {
      id: 'status',
      header: t('status'),
      width: '250px',
      hideable: false,
      cell: (s) => <StatusControl name={fullName(s)} value={statuses[s.id]} disabled={!editable} onChange={(v) => setStatus(s.id, v)} />,
    },
  ]

  const footerSummary = [
    c('students', { count: roster.length }),
    t('nAbsent', { count: count('absent') }),
    t('nLate', { count: count('late') }),
    count('leave') ? t('nOnLeave', { count: count('leave') }) : '',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <PageHeader
        back={isToday && period ? { to: '/staff', label: c('today') } : { to: '/staff/attendance', label: c('attendance') }}
        module="att"
        title={title}
        subtitle={subtitle}
        actions={
          <div className="flex flex-wrap items-center gap-2" aria-live="polite">
            <StatusPill variant="good">
              {c('att.present')} {count('present')}
            </StatusPill>
            <StatusPill variant="bad">
              {c('att.absent')} {count('absent')}
            </StatusPill>
            <StatusPill variant="warn">
              {c('att.late')} {count('late')}
            </StatusPill>
            {count('halfday') > 0 && (
              <StatusPill variant="warn">
                {c('att.halfDay')} {count('halfday')}
              </StatusPill>
            )}
            {count('leave') > 0 && (
              <StatusPill>
                {c('att.leave')} {count('leave')}
              </StatusPill>
            )}
            {submitted && !editing && isToday && !pending && (
              <Button variant="outline" disabled={yearLock.blocked} onClick={() => setReasonOpen(true)}>
                <Pencil />
                {c('edit')}
              </Button>
            )}
          </div>
        }
      />

      {corrections.length > 0 && (
        <ul className="-mt-3 mb-4 space-y-1">
          {corrections.map((corr) => (
            <li key={corr.id} className="flex items-center gap-2 text-sm text-ink2">
              <Pencil className="size-3.5 shrink-0 text-ink3" aria-hidden />
              {t('mark.correctedBy', { name: getStaff(corr.by)?.name ?? corr.byName ?? t('mark.staff'), time: formatTime(corr.at) })} · {reasonLabel(t, corr.reason)} ·{' '}
              {t('mark.changes', { count: corr.changes })}
            </li>
          ))}
        </ul>
      )}

      {submitted && (
        <p className={cn('mb-4 rounded-control px-4 py-2.5 text-sm', editing || pending ? 'bg-role-tint text-ink' : 'bg-paper2 text-ink2')} role={pending ? 'status' : undefined}>
          {pending
            ? t('mark.queuedBanner')
            : editing
              ? t('mark.editingBanner', { reason: reasonLabel(t, reason ?? '') })
              : isToday
                ? t('mark.readOnlyToday')
                : t('mark.readOnlyPast')}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-64 max-w-full">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
          <Input aria-label={t('mark.searchAria')} placeholder={t('mark.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} className="bg-paper pl-9" />
        </div>
        {editable && (
          <Button variant="outline" disabled={yearLock.blocked} onClick={markAllPresent}>
            <CheckCheck />
            {t('mark.allPresent')}
          </Button>
        )}
        <ul className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink2" aria-label={t('legend')}>
          {STATUSES.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <span aria-hidden className={cn('inline-flex h-5 min-w-7 items-center justify-center rounded px-1 text-[10px] font-bold', s.active)}>
                {s.short}
              </span>
              {t(`mark.status.${s.key}`)}
            </li>
          ))}
        </ul>
      </div>
      {editable && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-ink3">
          {phone ? (
            <Hand className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <Keyboard className="size-3.5 shrink-0" aria-hidden />
          )}
          {phone ? t('mark.tapHint') : t('mark.keyboard', { keys: STATUSES.map((s) => s.hotkey.toUpperCase()).join(' ') })}
        </p>
      )}
      {carried > 0 && <p className="mt-1 text-xs text-ink3">{t('mark.carried', { count: carried })}</p>}

      {phone ? (
        <ul className="mt-3 flex flex-col gap-2" aria-label={t('mark.tableLabel', { title })}>
          {rows.length === 0 ? (
            <li className="rounded-card border border-line bg-paper">
              <EmptyState
                compact
                title={q ? t('mark.noMatch', { query: query.trim() }) : t('mark.noMatchAny')}
                description={t('mark.noMatchDesc')}
                action={{ label: c('clearSearch'), onClick: () => setQuery('') }}
              />
            </li>
          ) : (
            rows.map((s) => {
              const meta = META[statuses[s.id]]
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    aria-label={t('mark.statusAria', { name: fullName(s) })}
                    onPointerDown={() => startHold(s)}
                    onPointerUp={endHold}
                    onPointerLeave={endHold}
                    onPointerCancel={endHold}
                    onContextMenu={(e) => e.preventDefault()}
                    onClick={() => {
                      if (held.current) {
                        held.current = false
                        return
                      }
                      cycleStatus(s.id)
                    }}
                    className={cn(
                      'flex min-h-14 w-full items-center gap-3 rounded-card border border-line p-3 text-left select-none',
                      meta.tint,
                      editable ? 'cursor-pointer' : 'cursor-default',
                    )}
                  >
                    <span className="w-6 shrink-0 text-right text-sm font-semibold text-ink2 tabular-nums">{s.rollNo}</span>
                    <Avatar name={fullName(s)} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">{fullName(s)}</span>
                      <span className="block text-xs text-ink3">{meta.label}</span>
                    </span>
                    <span aria-hidden className={cn('inline-flex h-8 min-w-11 items-center justify-center rounded-control px-2 text-sm font-bold', meta.active)}>
                      {meta.short}
                    </span>
                  </button>
                </li>
              )
            })
          )}
        </ul>
      ) : (
        <div ref={tableRef} className="mt-3">
          <DataTable
            label={t('mark.tableLabel', { title })}
            data={rows}
            columns={columns}
            getRowId={(s) => s.id}
            pagination={false}
            controls={false}
            maxHeight="none"
            rowClassName={(s) => cn(META[statuses[s.id]].tint, 'scroll-mt-2 scroll-mb-24')}
            onRowKeyDown={onRowKeyDown}
            emptyState={
              <EmptyState
                compact
                title={q ? t('mark.noMatch', { query: query.trim() }) : t('mark.noMatchAny')}
                description={t('mark.noMatchDesc')}
                action={{ label: c('clearSearch'), onClick: () => setQuery('') }}
              />
            }
          />
        </div>
      )}

      <div className="sticky bottom-0 z-10 -mx-4 -mb-4 mt-6 border-t border-line bg-paper/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:-mx-7 lg:-mb-7 lg:px-7 lg:pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 text-sm text-ink2">{footerSummary}</p>
          <YearLockHint lock={yearLock} />
          {!submitted ? (
            <Button size="lg" disabled={saving || yearLock.blocked} onClick={() => setConfirmOpen(true)}>
              {t('mark.submit', { count: roster.length })}
            </Button>
          ) : editing ? (
            <div className="flex gap-2">
              <Button variant="outline" onClick={cancelEdit}>
                {c('cancel')}
              </Button>
              <Button size="lg" disabled={saving || yearLock.blocked} onClick={() => void saveCorrections()}>
                {c('saveChanges')}
              </Button>
            </div>
          ) : (
            <Button variant="outline" onClick={() => navigate(isToday ? '/staff' : '/staff/attendance')}>
              {isToday ? t('backToToday') : t('mark.backToHistory')}
            </Button>
          )}
        </div>
      </div>

      <Dialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t('mark.confirmTitle', { section: sectionLabel(sectionId) })}
        description={[period ? c('periodN', { n: period }) : '', formatDate(parseISODate(date)), c('students', { count: roster.length })].filter(Boolean).join(' · ')}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {c('back')}
            </Button>
            <Button disabled={saving || yearLock.blocked} onClick={() => void confirmSubmit()}>
              {c('submit')}
            </Button>
          </>
        }
      >
        {absentees.length ? (
          <div>
            <p className="mb-2 text-sm font-semibold text-ink">{t('mark.confirmAbsent', { count: absentees.length })}</p>
            <ul className="divide-y divide-line rounded-card border border-line">
              {absentees.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-3 py-2">
                  <Avatar name={fullName(s)} size="sm" />
                  <span className="flex-1 text-sm font-semibold text-ink">{fullName(s)}</span>
                  <span className="shrink-0 text-xs text-ink3">{c('rollNo', { roll: s.rollNo })}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-sm text-ink2">{t('mark.nobodyAbsent')}</p>
        )}
        {(count('late') > 0 || count('halfday') > 0 || count('leave') > 0) && (
          <p className="mt-3 text-sm text-ink3">
            {t('mark.also', {
              list: [t('nLate', { count: count('late') }), t('nHalfDay', { count: count('halfday') }), t('nOnApprovedLeave', { count: count('leave') })].join(' · '),
            })}
          </p>
        )}
      </Dialog>

      <Dialog
        open={reasonOpen}
        onOpenChange={setReasonOpen}
        size="sm"
        title={t('mark.reasonTitle')}
        description={t('mark.reasonDesc')}
        footer={
          <>
            <Button variant="outline" onClick={() => setReasonOpen(false)}>
              {c('cancel')}
            </Button>
            <Button
              disabled={!reason}
              onClick={() => {
                setReasonOpen(false)
                setCorrectionKey(newIdempotencyKey())
                setEditing(true)
              }}
            >
              {t('mark.startEditing')}
            </Button>
          </>
        }
      >
        <div role="radiogroup" aria-label={c('reason')} className="grid gap-2">
          {REASONS.map((r) => (
            <button
              key={r.value}
              type="button"
              role="radio"
              aria-checked={reason === r.value}
              onClick={() => setReason(r.value)}
              className={cn(
                'flex min-h-control cursor-pointer items-center gap-3 rounded-control border px-3 py-2 text-left text-sm font-semibold',
                reason === r.value ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
              )}
            >
              <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border-2', reason === r.value ? 'border-role' : 'border-ink3/40')}>
                {reason === r.value && <span className="size-2 rounded-full bg-role" />}
              </span>
              {t(r.key)}
            </button>
          ))}
        </div>
      </Dialog>

      {/* Press and hold on a phone: the two statuses a tap doesn't cycle through. */}
      <Dialog
        open={holdTarget !== null}
        onOpenChange={(open) => !open && setHoldTarget(null)}
        size="sm"
        title={t('mark.moreStatuses')}
        description={holdTarget ? `${fullName(holdTarget)} · ${c('rollNo', { roll: holdTarget.rollNo })}` : undefined}
      >
        <div role="radiogroup" aria-label={holdTarget ? t('mark.statusAria', { name: fullName(holdTarget) }) : t('mark.moreStatuses')} className="grid gap-2">
          {STATUSES.map((s) => {
            const on = holdTarget ? statuses[holdTarget.id] === s.key : false
            return (
              <button
                key={s.key}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  if (holdTarget) setStatus(holdTarget.id, s.key)
                  setHoldTarget(null)
                }}
                className={cn(
                  'flex min-h-control cursor-pointer items-center gap-3 rounded-control border px-3 py-2 text-left text-sm font-semibold',
                  on ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
                )}
              >
                <span aria-hidden className={cn('inline-flex h-7 min-w-9 items-center justify-center rounded px-2 text-xs font-bold', s.active)}>
                  {s.short}
                </span>
                {t(`mark.status.${s.key}`)}
              </button>
            )
          })}
        </div>
      </Dialog>
    </>
  )
}

/** P / A / L / HD / LV. Buttons skip the tab order: keyboard users use the row shortcuts. */
export function StatusControl({ name, value, disabled, onChange }: { name: string; value: MarkStatus; disabled: boolean; onChange: (v: MarkStatus) => void }) {
  const t = useT('teacher')
  return (
    <div role="radiogroup" aria-label={t('mark.statusAria', { name })} className="inline-flex rounded-control border border-line bg-paper p-0.5">
      {STATUSES.map((s) => {
        const on = value === s.key
        const label = t(`mark.status.${s.key}`)
        return (
          <button
            key={s.key}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={label}
            title={t('mark.statusTitle', { label, key: s.hotkey.toUpperCase() })}
            tabIndex={-1}
            disabled={disabled && !on}
            onClick={(e) => {
              e.stopPropagation()
              onChange(s.key)
            }}
            className={cn(
              'h-7 min-w-9 rounded-[6px] px-2 text-xs font-bold transition-colors',
              on ? s.active : 'text-ink3 hover:bg-paper2',
              disabled ? 'cursor-default disabled:hover:bg-transparent' : 'cursor-pointer',
            )}
          >
            {s.short}
          </button>
        )
      })}
    </div>
  )
}
