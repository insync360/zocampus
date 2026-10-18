import { useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'
import { CornerDownRight, FileSpreadsheet, Keyboard, Lock, PencilLine, Save, Send, Undo2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime, formatDayMonth, parseISODate } from '@/lib/format'
import { useT } from '@/i18n'
import {
  fullName,
  getExamPublishedOn,
  getMarkModerations,
  getMarkSubmission,
  getMarks,
  getPaperSentBack,
  getStaff,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
  type ClassSubject,
  type Exam,
  type Mark,
  type MarksImportRow,
  type Student,
} from '@/mock'
import { newIdempotencyKey } from '@/lib/api'
import { isPaperLocked, useExamsActions } from '@/data/exams/actions'
import { cachedExamStaffName, cachedExamsToday, cachedPaper } from '@/data/exams/read'
import { isApiSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { Avatar, DataTable, EmptyState, PageHeader, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { computeStats, EXAM_STATUS_LABEL, gradeOf, gradeVariant, parseMark, round1, type ParsedMark } from './grading'
import { MarksImportDialog } from './MarksImportDialog'
import { SubmitMarksDialog } from './SubmitMarksDialog'
import { useYearWriteBlock } from '@/data/years/mode'
import { YearLockHint } from '@/components/app'

const keyOf = (c: ClassSubject) => `${c.sectionId}|${c.subjectId}`
/** "10-A Maths" */
const labelOf = (c: ClassSubject) => `${sectionLabel(c.sectionId)} ${subjectShort(c.subjectId)}`
/** Pasted cells that mean "absent". */
const ABSENT_TEXT = /^(ab|a|absent)$/i

interface MarksEntryProps {
  exam: Exam
  /** Newest first. */
  exams: Exam[]
  classSubject: ClassSubject
  options: ClassSubject[]
  teacherId: string
  onExamChange: (examId: string) => void
  onClassChange: (c: ClassSubject) => void
}

/** Spreadsheet-like marks entry for one exam, class and subject. Read-only once submitted or published. */
export function MarksEntry({ exam, exams, classSubject, options, teacherId, onExamChange, onClassChange }: MarksEntryProps) {
  const yearLock = useYearWriteBlock()
  const t = useT('marks')
  const c = useT('common')
  // Prompt 25: in an API session these save through the API (the server checks every mark and locks the paper on submit).
  const { saveMarks, submitMarks } = useExamsActions()
  const tableRef = useRef<HTMLDivElement>(null)

  const { sectionId, subjectId } = classSubject
  const label = labelOf(classSubject)
  // In an API session the class-subject must have a paper of its own in this exam (another class's doesn't count).
  const paper = isApiSource() && !cachedPaper(exam.id, sectionId, subjectId) ? undefined : exam.subjects.find((s) => s.subjectId === subjectId)
  const max = paper?.maxMarks ?? 0
  const stored = getMarks(exam.id, sectionId, subjectId)
  const roster = stored.map((m) => m.student)
  const submission = getMarkSubmission(exam.id, sectionId, subjectId)
  const publishedOn = getExamPublishedOn(exam.id)
  const published = exam.status === 'published'
  // A draft exam doesn't take marks until the exam cell opens marks entry (the server refuses them too).
  const notOpen = exam.status === 'draft'
  const locked = published || exam.status === 'moderation' || notOpen || Boolean(submission)

  // The table shows the saved marks with this screen's unsaved edits over them: only the rows the teacher touched are
  // held here, so marks saved elsewhere (another device, the exam cell) show through, and a save sends only her changes.
  const [edits, setEdits] = useState<{ values: Record<string, string>; absent: Record<string, boolean> }>({ values: {}, absent: {} })
  const savedValues = Object.fromEntries(stored.map((m) => [m.studentId, m.marks == null ? '' : String(m.marks)]))
  const savedAbsent = Object.fromEntries(stored.map((m) => [m.studentId, m.absent]))
  // A locked paper shows what is saved, never an edit that didn't reach the server.
  const values: Record<string, string> = locked ? savedValues : { ...savedValues, ...edits.values }
  const absent: Record<string, boolean> = locked ? savedAbsent : { ...savedAbsent, ...edits.absent }
  const [dirty, setDirty] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importRun, setImportRun] = useState(0)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  // One key per set of marks: a retry after a lost answer is the same submit; any edit makes it a new one.
  const [submitKey, setSubmitKey] = useState(newIdempotencyKey)
  // The edits as of the latest event (a save's answer arrives later than the render that sent it).
  const editsNow = useRef(edits)
  function edit(valuePatch: Record<string, string>, absentPatch: Record<string, boolean>) {
    const p = editsNow.current
    const next = { values: { ...p.values, ...valuePatch }, absent: { ...p.absent, ...absentPatch } }
    editsNow.current = next
    setEdits(next)
    setSubmitKey(newIdempotencyKey())
    setDirty(true)
  }

  const parsed = (id: string): ParsedMark => (absent[id] ? { state: 'empty' } : parseMark(values[id] ?? '', max))
  const indexOf = new Map(roster.map((s, i) => [s.id, i]))
  const entered = roster.filter((s) => absent[s.id] || parsed(s.id).state === 'ok').length
  const errorIds = roster.filter((s) => parsed(s.id).state === 'error').map((s) => s.id)
  const absentCount = roster.filter((s) => absent[s.id]).length
  const left = roster.length - entered - errorIds.length
  const complete = roster.length > 0 && entered === roster.length
  const scored = roster.flatMap((s) => {
    const p = parsed(s.id)
    return p.state === 'ok' ? [{ name: fullName(s), value: p.value }] : []
  })
  const stats = computeStats(scored, absentCount, roster.length)
  const firstBlank = roster.findIndex((s) => !absent[s.id] && parsed(s.id).state !== 'ok')

  // ── Editing ──
  function setValue(id: string, v: string) {
    edit({ [id]: v }, {})
  }

  function setAbsentFor(id: string, on: boolean) {
    edit(on ? { [id]: '' } : {}, { [id]: on })
  }

  /** Focuses the nearest enabled marks input from `from` in direction `dir`. */
  function focusInput(from: number, dir: 1 | -1) {
    for (let i = from; i >= 0 && i < roster.length; i += dir) {
      const el = tableRef.current?.querySelector<HTMLInputElement>(`input[data-mark-index="${i}"]`)
      if (el && !el.disabled) {
        el.focus({ preventScroll: true })
        el.select()
        el.closest('tr')?.scrollIntoView({ block: 'nearest' })
        return
      }
    }
  }

  function onMoveKey(e: KeyboardEvent<HTMLElement>, index: number) {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault()
      focusInput(index + 1, 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusInput(index - 1, -1)
    }
  }

  /** A pasted column (from Excel or Sheets) fills consecutive rows from this one. "AB" marks a student absent. */
  function onPaste(e: ClipboardEvent<HTMLInputElement>, index: number) {
    const cells = e.clipboardData.getData('text').replace(/\r/g, '').split(/[\n\t]/).map((c) => c.trim())
    while (cells.length && !cells[cells.length - 1]) cells.pop()
    if (cells.length <= 1) return
    e.preventDefault()
    const targets = roster.slice(index, index + cells.length)
    edit(
      Object.fromEntries(targets.map((s, i) => [s.id, ABSENT_TEXT.test(cells[i]) ? '' : cells[i]])),
      Object.fromEntries(targets.map((s, i) => [s.id, ABSENT_TEXT.test(cells[i])])),
    )
    const extra = cells.length - targets.length
    const range = t('toast.pastedRange', { from: targets[0].rollNo, to: targets[targets.length - 1].rollNo })
    toast.info(t('toast.pasted', { count: targets.length }), {
      description: extra > 0 ? `${range} · ${t('toast.pastedExtra', { count: extra })}` : range,
    })
  }

  // ── Actions ──
  const toMarks = (): Mark[] =>
    roster.map((s) => {
      const p = parsed(s.id)
      return { examId: exam.id, studentId: s.id, subjectId, marks: p.state === 'ok' ? p.value : null, absent: Boolean(absent[s.id]) }
    })

  /**
   * The rows a save or a submit sends. In an API session only the rows that differ from what is saved (the server
   * keeps every other row as it is, so nothing saved elsewhere is overwritten or cleared); the mock store takes all.
   */
  function rowsToSend(): Mark[] {
    const all = toMarks()
    if (!isApiSource()) return all
    const was = new Map(stored.map((m) => [m.studentId, m]))
    return all.filter((m) => {
      const before = was.get(m.studentId)
      return !before || before.marks !== m.marks || before.absent !== m.absent
    })
  }

  /**
   * After a save or a submit the saved marks are the screen's: drop the edits that were sent. A row the teacher
   * changed while the save was on its way (`sent` is what the screen held when it left) stays, still unsaved.
   */
  function afterSaved(sent: typeof edits) {
    const now = editsNow.current
    const keep = <T,>(current: Record<string, T>, was: Record<string, T>) =>
      Object.fromEntries(Object.entries(current).filter(([id, v]) => !(id in was) || was[id] !== v))
    const next = { values: keep(now.values, sent.values), absent: keep(now.absent, sent.absent) }
    editsNow.current = next
    setEdits(next)
    setDirty(Object.keys(next.values).length + Object.keys(next.absent).length > 0)
  }

  function blockOnErrors() {
    if (!errorIds.length) return false
    toast.error(t('toast.fixFirst', { count: errorIds.length }), { description: t('toast.fixFirstDesc', { max }) })
    focusInput(indexOf.get(errorIds[0]) ?? 0, 1)
    return true
  }

  async function saveDraft() {
    if (saving || blockOnErrors()) return
    setSaving(true)
    try {
      const sent = editsNow.current
      await saveMarks({ examId: exam.id, sectionId, subjectId, marks: rowsToSend() })
      afterSaved(sent)
      toast.success(t('toast.draftSaved'), { description: t('toast.draftSavedDesc', { label, entered, total: roster.length }) })
    } catch (error) {
      toast.error(t('toast.saveFailed'), { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function confirmSubmit() {
    if (saving || blockOnErrors() || !complete) return
    setSaving(true)
    try {
      const sent = editsNow.current
      await submitMarks({ examId: exam.id, sectionId, subjectId, by: teacherId, marks: rowsToSend() }, { idempotencyKey: submitKey })
      setConfirmOpen(false)
      afterSaved(sent)
      toast.success(t('toast.submitted'), { description: t('toast.submittedDesc', { exam: exam.name, label }) })
    } catch (error) {
      // Locked meanwhile (submitted from another device, or by the exam cell): the screen reloads it locked.
      if (isPaperLocked(error)) setConfirmOpen(false)
      toast.error(t('toast.submitFailed'), { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  function importRows(rows: MarksImportRow[]) {
    const valid = rows.filter((r): r is MarksImportRow & { studentId: string } => !r.error && Boolean(r.studentId))
    // "AB" in an API session's sheet marks the student absent.
    edit(
      Object.fromEntries(valid.map((r) => [r.studentId, r.absent ? '' : String(r.marks)])),
      Object.fromEntries(valid.map((r) => [r.studentId, Boolean(r.absent)])),
    )
    const skipped = rows.length - valid.length
    const filled = t('toast.importedDesc', { count: valid.length })
    toast.success(t('toast.imported'), { description: skipped ? `${filled} · ${t('toast.importedSkipped', { count: skipped })}` : filled })
  }

  // ── Layout pieces ──
  const examStatus = (e: Exam) => {
    const sub = e.status === 'marks_entry' ? getMarkSubmission(e.id, sectionId, subjectId) : undefined
    return sub ? (sub.status === 'approved' ? t('examStatus.moderated') : t('examStatus.submitted')) : EXAM_STATUS_LABEL[e.status]
  }

  const selectors = (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <Select value={exam.id} onValueChange={onExamChange}>
        <SelectTrigger aria-label={t('select.exam')} className="w-80 max-w-full bg-paper font-semibold text-ink">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {exams.map((e) => (
            <SelectItem key={e.id} value={e.id}>
              {e.name} · {examStatus(e)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={keyOf(classSubject)}
        onValueChange={(v) => {
          const c = options.find((o) => keyOf(o) === v)
          if (c) onClassChange(c)
        }}
      >
        <SelectTrigger aria-label={t('select.classSubject')} className="w-44 bg-paper font-semibold text-ink">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {options.map((o) => (
            <SelectItem key={keyOf(o)} value={keyOf(o)}>
              {labelOf(o)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )

  if (!paper) {
    return (
      <>
        <PageHeader module="aca" title={c('marks')} subtitle={`${exam.name} · ${label}`} />
        {selectors}
        <EmptyState
          module="aca"
          title={t('empty.notInExam.title', { subject: subjectShort(subjectId), exam: exam.name })}
          description={t('empty.notInExam.desc')}
          action={exams[0] && exams[0].id !== exam.id ? { label: t('empty.openExam', { exam: exams[0].name }), onClick: () => onExamChange(exams[0].id) } : undefined}
        />
      </>
    )
  }

  const statusPill = published ? (
    <StatusPill variant="good">{publishedOn ? t('pill.publishedOn', { date: formatDayMonth(parseISODate(publishedOn)) }) : t('pill.published')}</StatusPill>
  ) : submission ? (
    <StatusPill variant="good">
      {submission.status === 'approved'
        ? // A signed-in session says who approved (the exam cell or the principal); the mock reads the designation.
          (submission.decidedByRole ? submission.decidedByRole === 'principal' : getStaff(submission.decidedBy ?? '')?.designation === 'Principal')
          ? t('pill.approvedPrincipal')
          : t('pill.moderatedCell')
        : t('pill.awaitingHod')}
    </StatusPill>
  ) : exam.status === 'moderation' ? (
    <StatusPill variant="warn">{t('pill.inModeration')}</StatusPill>
  ) : notOpen ? (
    <StatusPill>{t('pill.notOpen')}</StatusPill>
  ) : (
    <StatusPill>{dirty ? t('pill.unsaved') : t('pill.notSubmitted')}</StatusPill>
  )

  const actions = locked ? (
    statusPill
  ) : (
    <>
      {statusPill}
      <YearLockHint lock={yearLock} />
      <Button
        variant="outline"
        disabled={yearLock.blocked}
        onClick={() => {
          setImportRun((n) => n + 1)
          setImportOpen(true)
        }}
      >
        <FileSpreadsheet />
        {t('action.import')}
      </Button>
      <Button variant="outline" onClick={saveDraft} disabled={saving || yearLock.blocked}>
        <Save />
        {t('action.saveDraft')}
      </Button>
      <Button
        disabled={!complete || saving || yearLock.blocked}
        onClick={() => {
          if (blockOnErrors()) return
          setConfirmOpen(true)
        }}
        aria-describedby="marks-progress-note"
      >
        <Send />
        {t('action.submit')}
      </Button>
    </>
  )

  // The school's day (the API's in a real session) for "Today, 1:10 PM".
  const schoolToday = (isApiSource() ? cachedExamsToday() : null) || TODAY_ISO
  const when = submission ? formatDateTime(submission.at, schoolToday) : ''
  // A name from the people the screens know, or from the exams responses (who submitted, approved or sent back).
  const nameOf = (id: string | undefined) => (id ? (getStaff(id)?.name ?? cachedExamStaffName(id)) : undefined)
  // Prompt 26: what the exam cell or the principal last did with this paper: sent it back (with a reason), or changed
  // marks on it after she submitted (each with its reason).
  const sentBack = !submission && !published ? getPaperSentBack(exam.id, sectionId, subjectId) : undefined
  const moderations = getMarkModerations(exam.id, sectionId, subjectId)
  const lockNote = published
    ? publishedOn
      ? t('lock.publishedOn', { date: formatDate(parseISODate(publishedOn)) })
      : t('lock.published')
    : submission
      ? submission.status === 'approved'
        ? submission.by === submission.decidedBy
          ? t('lock.moderatedBy', { name: nameOf(submission.by) ?? t('lock.theExamCell'), when })
          : t('lock.approvedBy', {
              name: nameOf(submission.by) ?? t('lock.theTeacher'),
              when,
              approver: nameOf(submission.decidedBy) ?? (submission.decidedByRole === 'admin' ? t('lock.theExamCell') : t('lock.thePrincipal')),
            })
        : t('lock.submittedBy', { name: nameOf(submission.by) ?? t('lock.theTeacher'), when })
      : exam.status === 'moderation'
        ? t('lock.inModeration')
        : notOpen
          ? t('lock.notOpen')
          : undefined

  const columns: Column<Student>[] = [
    { id: 'roll', header: c('roll'), width: '72px', align: 'right', hideable: false, cell: (s) => <span className="font-semibold text-ink2 tabular-nums">{s.rollNo}</span> },
    {
      id: 'student',
      header: c('student'),
      hideable: false,
      cell: (s) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={fullName(s)} size="sm" />
          <span className="font-semibold text-ink">{fullName(s)}</span>
        </span>
      ),
    },
    {
      id: 'marks',
      header: t('col.marks', { max }),
      width: '170px',
      hideable: false,
      cell: (s) => {
        const p = parsed(s.id)
        const i = indexOf.get(s.id) ?? 0
        if (locked) {
          if (absent[s.id]) return <span className="text-ink3">—</span>
          return p.state === 'ok' ? (
            <span className="tabular-nums">
              <span className="font-semibold text-ink">{p.value}</span>
              <span className="text-ink3">/{max}</span>
            </span>
          ) : (
            <span className="text-ink3">{t('notEntered')}</span>
          )
        }
        return (
          <span className="flex items-center gap-1.5">
            <Input
              data-mark-index={i}
              value={absent[s.id] ? '' : (values[s.id] ?? '')}
              disabled={Boolean(absent[s.id])}
              placeholder={absent[s.id] ? 'AB' : undefined}
              inputMode="decimal"
              autoComplete="off"
              aria-label={t('input.aria', { name: fullName(s), roll: s.rollNo, max })}
              aria-invalid={p.state === 'error'}
              aria-describedby={p.state === 'error' ? `mark-error-${s.id}` : undefined}
              className={cn(
                'h-9 w-20 bg-paper text-right font-semibold tabular-nums',
                p.state === 'error' && 'border-bad focus-visible:border-bad focus-visible:ring-bad/30',
              )}
              onChange={(e) => setValue(s.id, e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => onMoveKey(e, i)}
              onPaste={(e) => onPaste(e, i)}
            />
            <span className="text-sm text-ink3 tabular-nums">/{max}</span>
          </span>
        )
      },
    },
    {
      id: 'absent',
      header: c('att.absent'),
      width: '100px',
      align: 'center',
      hideable: false,
      cell: (s) =>
        locked ? (
          absent[s.id] ? (
            <StatusPill size="sm">{c('att.absent')}</StatusPill>
          ) : null
        ) : (
          <Checkbox
            checked={Boolean(absent[s.id])}
            onCheckedChange={(c) => setAbsentFor(s.id, c === true)}
            onKeyDown={(e) => onMoveKey(e, indexOf.get(s.id) ?? 0)}
            aria-label={t('absent.aria', { name: fullName(s) })}
          />
        ),
    },
    {
      id: 'pct',
      header: '%',
      width: '80px',
      align: 'right',
      cell: (s) => {
        const p = parsed(s.id)
        return p.state === 'ok' ? <span className="text-ink2 tabular-nums">{round1((p.value / max) * 100)}%</span> : <span className="text-ink3">—</span>
      },
    },
    {
      id: 'grade',
      header: c('grade'),
      width: '130px',
      cell: (s) => {
        const p = parsed(s.id)
        if (absent[s.id]) return <StatusPill size="sm">{c('att.absent')}</StatusPill>
        if (p.state === 'error')
          return (
            <span id={`mark-error-${s.id}`} className="text-xs font-semibold text-bad">
              {p.message}
            </span>
          )
        if (p.state === 'empty') return <span className="text-ink3">—</span>
        const g = gradeOf(p.value, max)
        return (
          <StatusPill size="sm" variant={gradeVariant(g)}>
            {g}
          </StatusPill>
        )
      },
    },
  ]

  const maxSub = t('summary.maxSub', { subject: subjectShort(subjectId), term: exam.term })
  const examDate = formatDate(parseISODate(paper.date))
  const averageValue = stats.average == null ? '—' : `${round1(stats.average)}/${max}`

  return (
    <>
      <PageHeader module="aca" title={c('marks')} subtitle={`${exam.name} · ${label}`} actions={actions} />
      {selectors}

      <section aria-label={t('summary.aria')} className="mb-4 grid grid-cols-2 divide-x divide-line rounded-card border border-line bg-paper lg:grid-cols-4">
        <SummaryCell label={t('summary.max')} value={String(max)} sub={maxSub} />
        <SummaryCell label={t('summary.date')} value={examDate} sub={exam.name} />
        <div className="min-w-0 px-5 py-3.5">
          <p className="text-xs font-semibold text-ink3">{t('summary.entered')}</p>
          <p className="mt-0.5 text-lg font-bold text-ink tabular-nums">{t('summary.enteredOf', { entered, total: roster.length })}</p>
          <div
            role="progressbar"
            aria-label={t('summary.enteredAria')}
            aria-valuemin={0}
            aria-valuemax={roster.length}
            aria-valuenow={entered}
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset"
          >
            <div className="h-full rounded-full bg-aca transition-[width]" style={{ width: `${roster.length ? (entered / roster.length) * 100 : 0}%` }} />
          </div>
          <p id="marks-progress-note" className="mt-1.5 text-xs text-ink3">
            {complete ? t('summary.everyone') : t('summary.left', { count: left })} · {t('summary.absent', { count: absentCount })}
            {errorIds.length > 0 && <span className="font-semibold text-bad"> · {t('summary.toFix', { count: errorIds.length })}</span>}
          </p>
        </div>
        <SummaryCell
          label={t('summary.average')}
          value={averageValue}
          sub={stats.average == null ? t('summary.averageEmpty') : t('summary.averageSub', { pct: round1((stats.average / max) * 100), count: stats.present })}
        />
      </section>

      {lockNote && (
        <p className="mb-4 flex items-center gap-2 rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2">
          <Lock className="size-4 shrink-0 text-ink3" aria-hidden />
          {lockNote}
        </p>
      )}

      {sentBack && (
        <p className="mb-4 flex items-start gap-2 rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2">
          <Undo2 className="mt-0.5 size-4 shrink-0 text-ink3" aria-hidden />
          <span>
            {t('sentBack.note', { name: nameOf(sentBack.by) ?? t('lock.theExamCell'), when: sentBack.at ? formatDateTime(sentBack.at, schoolToday) : '' })}
            {sentBack.reason && <span className="mt-0.5 block font-medium text-ink">{t('sentBack.reason', { reason: sentBack.reason })}</span>}
          </span>
        </p>
      )}

      {moderations.length > 0 && (
        <section aria-label={t('moderated.title', { count: moderations.length })} className="mb-4 rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2">
          <p className="flex items-center gap-2 font-medium text-ink">
            <PencilLine className="size-4 shrink-0 text-ink3" aria-hidden />
            {t('moderated.title', { count: moderations.length })}
          </p>
          <ul className="mt-1.5 flex flex-col gap-1">
            {moderations.map((m) => {
              const student = roster.find((s) => s.id === m.studentId)
              return (
                <li key={m.id}>
                  <span className="tabular-nums">
                    {t('moderated.row', { roll: student?.rollNo ?? '—', name: student ? fullName(student) : '', from: m.from ?? t('moderated.noMark'), to: m.to })}
                  </span>
                  <span className="text-ink3">
                    {' '}
                    · {m.reason}
                    {m.kind === 'correction' ? ` · ${t('moderated.afterPublishing')}` : ''}
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {!locked && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-ink3">
            <Keyboard className="size-3.5 shrink-0" aria-hidden />
            {t('keyboardHint')}
          </p>
          {firstBlank >= 0 && (
            <Button variant="ghost" size="sm" onClick={() => focusInput(firstBlank, 1)}>
              <CornerDownRight />
              {t('continueFrom', { roll: roster[firstBlank].rollNo })}
            </Button>
          )}
        </div>
      )}

      <div ref={tableRef}>
        <DataTable
          label={t('table.label', { exam: exam.name, label })}
          data={roster}
          columns={columns}
          getRowId={(s) => s.id}
          pagination={false}
          controls={false}
          maxHeight="none"
          rowClassName={(s) => cn('scroll-mt-2 scroll-mb-4', parsed(s.id).state === 'error' && 'bg-bad/[0.05]', absent[s.id] && 'bg-paper2/60')}
          emptyState={<EmptyState compact title={t('table.empty.title')} description={t('table.empty.desc')} />}
        />
      </div>

      {!locked && (
        <>
          <MarksImportDialog
            key={importRun}
            open={importOpen}
            onOpenChange={setImportOpen}
            examId={exam.id}
            sectionId={sectionId}
            subjectId={subjectId}
            max={max}
            roster={roster}
            onImport={importRows}
          />
          <SubmitMarksDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            title={t('submit.title', { exam: exam.name, label })}
            max={max}
            stats={stats}
            onConfirm={confirmSubmit}
            busy={saving}
          />
        </>
      )}
    </>
  )
}

/** One cell of the summary strip. The value keeps one line (full text in its tooltip); the sub line wraps. */
function SummaryCell({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="min-w-0 px-5 py-3.5">
      <p className="text-xs font-semibold text-ink3">{label}</p>
      <p className="mt-0.5 truncate text-lg font-bold text-ink tabular-nums" title={value}>
        {value}
      </p>
      {sub && <p className="mt-1 text-xs break-words text-ink3">{sub}</p>}
    </div>
  )
}
