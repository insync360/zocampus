import { useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'
import { CornerDownRight, FileSpreadsheet, Keyboard, Lock, Save, Send } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime, formatDayMonth, parseISODate } from '@/lib/format'
import {
  fullName,
  getExamPublishedOn,
  getMarkSubmission,
  getMarks,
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
import { useDataStore } from '@/store'
import { Avatar, DataTable, EmptyState, PageHeader, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { computeStats, EXAM_STATUS_LABEL, gradeOf, gradeVariant, parseMark, round1, type ParsedMark } from './grading'
import { MarksImportDialog } from './MarksImportDialog'
import { SubmitMarksDialog } from './SubmitMarksDialog'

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
  const saveMarks = useDataStore((s) => s.saveMarks)
  const submitMarks = useDataStore((s) => s.submitMarks)
  const tableRef = useRef<HTMLDivElement>(null)

  const { sectionId, subjectId } = classSubject
  const label = labelOf(classSubject)
  const paper = exam.subjects.find((s) => s.subjectId === subjectId)
  const max = paper?.maxMarks ?? 0
  const stored = getMarks(exam.id, sectionId, subjectId)
  const roster = stored.map((m) => m.student)
  const submission = getMarkSubmission(exam.id, sectionId, subjectId)
  const publishedOn = getExamPublishedOn(exam.id)
  const published = exam.status === 'published'
  const locked = published || exam.status === 'moderation' || Boolean(submission)

  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(stored.map((m) => [m.studentId, m.marks == null ? '' : String(m.marks)])))
  const [absent, setAbsent] = useState<Record<string, boolean>>(() => Object.fromEntries(stored.map((m) => [m.studentId, m.absent])))
  const [dirty, setDirty] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importRun, setImportRun] = useState(0)
  const [confirmOpen, setConfirmOpen] = useState(false)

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
    setValues((p) => ({ ...p, [id]: v }))
    setDirty(true)
  }

  function setAbsentFor(id: string, on: boolean) {
    setAbsent((p) => ({ ...p, [id]: on }))
    if (on) setValues((p) => ({ ...p, [id]: '' }))
    setDirty(true)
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
    setValues((p) => ({ ...p, ...Object.fromEntries(targets.map((s, i) => [s.id, ABSENT_TEXT.test(cells[i]) ? '' : cells[i]])) }))
    setAbsent((p) => ({ ...p, ...Object.fromEntries(targets.map((s, i) => [s.id, ABSENT_TEXT.test(cells[i])])) }))
    setDirty(true)
    const extra = cells.length - targets.length
    toast.info(`Pasted ${targets.length} marks`, {
      description: `Rolls ${targets[0].rollNo} to ${targets[targets.length - 1].rollNo}${extra > 0 ? ` · ${extra} extra ${extra === 1 ? 'value' : 'values'} ignored` : ''}`,
    })
  }

  // ── Actions ──
  const toMarks = (): Mark[] =>
    roster.map((s) => {
      const p = parsed(s.id)
      return { examId: exam.id, studentId: s.id, subjectId, marks: p.state === 'ok' ? p.value : null, absent: Boolean(absent[s.id]) }
    })

  function blockOnErrors() {
    if (!errorIds.length) return false
    const n = errorIds.length
    toast.error(`Fix ${n} ${n === 1 ? 'mark' : 'marks'} first`, { description: `Marks must be between 0 and ${max}.` })
    focusInput(indexOf.get(errorIds[0]) ?? 0, 1)
    return true
  }

  function saveDraft() {
    if (blockOnErrors()) return
    saveMarks(toMarks())
    setDirty(false)
    toast.success('Draft saved', { description: `${label} · ${entered} of ${roster.length} entered` })
  }

  function confirmSubmit() {
    if (blockOnErrors() || !complete) return
    submitMarks({ examId: exam.id, sectionId, subjectId, by: teacherId, marks: toMarks() })
    setConfirmOpen(false)
    setDirty(false)
    toast.success('Marks submitted', { description: `${exam.name} · ${label} · sent to the HOD for moderation` })
  }

  function importRows(rows: MarksImportRow[]) {
    const valid = rows.filter((r): r is MarksImportRow & { studentId: string } => !r.error && Boolean(r.studentId))
    setValues((p) => ({ ...p, ...Object.fromEntries(valid.map((r) => [r.studentId, String(r.marks)])) }))
    setAbsent((p) => ({ ...p, ...Object.fromEntries(valid.map((r) => [r.studentId, false])) }))
    setDirty(true)
    const skipped = rows.length - valid.length
    toast.success('Valid rows imported', { description: `${valid.length} marks filled in${skipped ? ` · ${skipped} rows skipped, enter those by hand` : ''}` })
  }

  // ── Layout pieces ──
  const examStatus = (e: Exam) => {
    const sub = e.status === 'marks_entry' ? getMarkSubmission(e.id, sectionId, subjectId) : undefined
    return sub ? (sub.status === 'approved' ? 'moderated' : 'submitted') : EXAM_STATUS_LABEL[e.status]
  }

  const selectors = (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <Select value={exam.id} onValueChange={onExamChange}>
        <SelectTrigger aria-label="Exam" className="w-80 bg-paper font-semibold text-ink">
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
        <SelectTrigger aria-label="Class and subject" className="w-44 bg-paper font-semibold text-ink">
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
        <PageHeader module="aca" title="Marks" subtitle={`${exam.name} · ${label}`} />
        {selectors}
        <EmptyState
          module="aca"
          title={`${subjectShort(subjectId)} isn't part of ${exam.name}`}
          description="Pick another exam to enter or view marks."
          action={exams[0] && exams[0].id !== exam.id ? { label: `Open ${exams[0].name}`, onClick: () => onExamChange(exams[0].id) } : undefined}
        />
      </>
    )
  }

  const statusPill = published ? (
    <StatusPill variant="good">{publishedOn ? `Published on ${formatDayMonth(parseISODate(publishedOn))}` : 'Published'}</StatusPill>
  ) : submission ? (
    <StatusPill variant="good">
      {submission.status === 'approved'
        ? getStaff(submission.decidedBy ?? '')?.designation === 'Principal'
          ? 'Approved by the principal'
          : 'Moderated by the exam cell'
        : 'Submitted · awaiting HOD'}
    </StatusPill>
  ) : exam.status === 'moderation' ? (
    <StatusPill variant="warn">In moderation</StatusPill>
  ) : (
    <StatusPill>{dirty ? 'Unsaved changes' : 'Not submitted'}</StatusPill>
  )

  const actions = locked ? (
    statusPill
  ) : (
    <>
      {statusPill}
      <Button
        variant="outline"
        onClick={() => {
          setImportRun((n) => n + 1)
          setImportOpen(true)
        }}
      >
        <FileSpreadsheet />
        Import from Excel
      </Button>
      <Button variant="outline" onClick={saveDraft}>
        <Save />
        Save draft
      </Button>
      <Button disabled={!complete} onClick={() => !blockOnErrors() && setConfirmOpen(true)} aria-describedby="marks-progress-note">
        <Send />
        Submit for moderation
      </Button>
    </>
  )

  const lockNote = published
    ? `Published to parents${publishedOn ? ` on ${formatDate(parseISODate(publishedOn))}` : ''}. These marks are read-only.`
    : submission
      ? submission.status === 'approved'
        ? submission.by === submission.decidedBy
          ? `Completed and moderated by ${getStaff(submission.by)?.name ?? 'the exam cell'}, ${formatDateTime(submission.at, TODAY_ISO)}. The marks stay locked.`
          : `Submitted by ${getStaff(submission.by)?.name ?? 'the teacher'}, ${formatDateTime(submission.at, TODAY_ISO)}, and approved by ${getStaff(submission.decidedBy ?? '')?.name ?? 'the principal'}. The marks stay locked.`
        : `Submitted by ${getStaff(submission.by)?.name ?? 'the teacher'}, ${formatDateTime(submission.at, TODAY_ISO)}. The marks are locked while the HOD moderates them.`
      : exam.status === 'moderation'
        ? 'This exam is in moderation. Marks are read-only.'
        : undefined

  const columns: Column<Student>[] = [
    { id: 'roll', header: 'Roll', width: '72px', align: 'right', hideable: false, cell: (s) => <span className="font-semibold text-ink2 tabular-nums">{s.rollNo}</span> },
    {
      id: 'student',
      header: 'Student',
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
      header: `Marks (out of ${max})`,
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
            <span className="text-ink3">Not entered</span>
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
              aria-label={`Marks for ${fullName(s)}, roll ${s.rollNo}, out of ${max}`}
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
      header: 'Absent',
      width: '90px',
      align: 'center',
      hideable: false,
      cell: (s) =>
        locked ? (
          absent[s.id] ? (
            <StatusPill size="sm">Absent</StatusPill>
          ) : null
        ) : (
          <Checkbox
            checked={Boolean(absent[s.id])}
            onCheckedChange={(c) => setAbsentFor(s.id, c === true)}
            onKeyDown={(e) => onMoveKey(e, indexOf.get(s.id) ?? 0)}
            aria-label={`${fullName(s)} absent`}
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
      header: 'Grade',
      width: '130px',
      cell: (s) => {
        const p = parsed(s.id)
        if (absent[s.id]) return <StatusPill size="sm">Absent</StatusPill>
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

  return (
    <>
      <PageHeader module="aca" title="Marks" subtitle={`${exam.name} · ${label}`} actions={actions} />
      {selectors}

      <section aria-label="Marks summary" className="mb-4 grid grid-cols-4 divide-x divide-line rounded-card border border-line bg-paper">
        <SummaryCell label="Max marks" value={String(max)} sub={`${subjectShort(subjectId)} paper · ${exam.term}`} />
        <SummaryCell label="Exam date" value={formatDate(parseISODate(paper.date))} sub={exam.name} />
        <div className="min-w-0 px-5 py-3.5">
          <p className="text-xs font-semibold text-ink3">Entered</p>
          <p className="mt-0.5 text-lg font-bold text-ink tabular-nums">
            {entered} of {roster.length} entered
          </p>
          <div
            role="progressbar"
            aria-label="Marks entered"
            aria-valuemin={0}
            aria-valuemax={roster.length}
            aria-valuenow={entered}
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset"
          >
            <div className="h-full rounded-full bg-aca transition-[width]" style={{ width: `${roster.length ? (entered / roster.length) * 100 : 0}%` }} />
          </div>
          <p id="marks-progress-note" className="mt-1.5 text-xs text-ink3">
            {complete ? 'Everyone entered' : `${left} left`} · {absentCount} absent
            {errorIds.length > 0 && <span className="font-semibold text-bad"> · {errorIds.length} to fix</span>}
          </p>
        </div>
        <SummaryCell
          label="Class average"
          value={stats.average == null ? '—' : `${round1(stats.average)}/${max}`}
          sub={stats.average == null ? 'Appears as you enter marks' : `${round1((stats.average / max) * 100)}% · ${stats.present} with marks`}
        />
      </section>

      {lockNote && (
        <p className="mb-4 flex items-center gap-2 rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2">
          <Lock className="size-4 text-ink3" aria-hidden />
          {lockNote}
        </p>
      )}

      {!locked && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-xs text-ink3">
            <Keyboard className="size-3.5" aria-hidden />
            Enter or ↓ next student · ↑ back · Tab to Absent · typing replaces the value · paste a column from Excel to fill down
          </p>
          {firstBlank >= 0 && (
            <Button variant="ghost" size="sm" onClick={() => focusInput(firstBlank, 1)}>
              <CornerDownRight />
              Continue from roll {roster[firstBlank].rollNo}
            </Button>
          )}
        </div>
      )}

      <div ref={tableRef}>
        <DataTable
          label={`${exam.name} marks for ${label}`}
          data={roster}
          columns={columns}
          getRowId={(s) => s.id}
          pagination={false}
          controls={false}
          maxHeight="none"
          rowClassName={(s) => cn('scroll-mt-2 scroll-mb-4', parsed(s.id).state === 'error' && 'bg-bad/[0.05]', absent[s.id] && 'bg-paper2/60')}
          emptyState={<EmptyState compact title="No students in this class" description="Students appear here once they are admitted to the section." />}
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
            onImport={importRows}
          />
          <SubmitMarksDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            title={`Submit ${exam.name} marks for ${label}?`}
            max={max}
            stats={stats}
            onConfirm={confirmSubmit}
          />
        </>
      )}
    </>
  )
}

function SummaryCell({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="min-w-0 px-5 py-3.5">
      <p className="text-xs font-semibold text-ink3">{label}</p>
      <p className="mt-0.5 truncate text-lg font-bold text-ink tabular-nums">{value}</p>
      {sub && <p className="mt-1 truncate text-xs text-ink3">{sub}</p>}
    </div>
  )
}
