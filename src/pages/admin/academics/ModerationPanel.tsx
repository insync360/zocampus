import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Bell, CheckCircle2, FileSpreadsheet, RotateCcw, Save, Undo2 } from 'lucide-react'
import { MIN_MODERATION_REASON, MAX_MODERATION_REASON, type MarkValue } from '@shared/exams'
import { formatDate, formatDateTime, parseISODate } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { cn } from '@/lib/utils'
import {
  getExamPublishedOn,
  getMarkModerations,
  getMarks,
  getMarksImportPreview,
  getPaperStatus,
  getStaff,
  MARKS_IMPORT_FILE,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
  type Exam,
  type Mark,
} from '@/mock'
import { useExamsActions } from '@/data/exams/actions'
import { examsKeys, usePaperMarksLoader } from '@/data/exams/loaders'
import { cachedExamsToday } from '@/data/exams/read'
import { isMarksChanged, isMovedOn, useModerationActions, type SeenMark } from '@/data/exams/moderation-actions'
import { actionErrorMessage } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { useDataStore, useSession } from '@/store'
import { EmptyState, SidePanel, Skeleton, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { gradeOf, gradeVariant, parseMark, round1 } from '@/pages/staff/marks/grading'
import { paperTeacher, PaperPill, teacherName } from './academicsUi'
import { useYearWriteBlock } from '@/data/years/mode'
import { YearLockHint } from '@/components/app'

type Entry = { kind: 'empty' } | { kind: 'absent' } | { kind: 'ok'; value: number } | { kind: 'error'; message: string }

/** "AB" (or "A") = absent; otherwise whole or half marks from 0 to max. */
function parseEntry(raw: string, max: number): Entry {
  if (/^\s*ab?\s*$/i.test(raw)) return { kind: 'absent' }
  const p = parseMark(raw, max)
  return p.state === 'ok' ? { kind: 'ok', value: p.value } : p.state === 'error' ? { kind: 'error', message: p.message } : { kind: 'empty' }
}
const norm = (raw: string) => (/^\s*ab?\s*$/i.test(raw) ? 'AB' : raw.trim())
/** A saved mark as the table shows it: "AB", the marks, or blank. */
const textOf = (m: { marks: number | null; absent: boolean }) => (m.absent ? 'AB' : m.marks != null ? String(m.marks) : '')
/** A saved mark as the server compares it (null: the student has none). */
const valueOf = (m: { marks: number | null; absent: boolean }): MarkValue | null => (m.absent ? { marks: null, absent: true } : m.marks != null ? { marks: m.marks, absent: false } : null)

/**
 * One paper (class × subject) for the exam cell: an editable marks table and "Approve". Papers the teacher hasn't
 * finished can be completed from their marks sheet. Moderated and published papers are read-only.
 *
 * In a signed-in session (Prompt 26) every step goes through the API: a change to a submitted paper needs a reason and
 * is recorded with who, when, the old and the new mark; each change names the mark this panel was showing, so it never
 * overwrites one it didn't show; an approved paper can be reopened; and a published paper's mark can be corrected (the
 * report cards stay as issued until they are reissued).
 */
export function ModerationPanel({ open, onOpenChange, exam, sectionId, subjectId }: { open: boolean; onOpenChange: (open: boolean) => void; exam: Exam; sectionId: string; subjectId: string }) {
  const yearLock = useYearWriteBlock()
  const api = useDataSource() === 'api'
  const moderatePaper = useDataStore((s) => s.moderatePaper)
  const decide = useDataStore((s) => s.decideMarkSubmission)
  const actions = useModerationActions()
  const { previewMarksImport } = useExamsActions()
  const queryClient = useQueryClient()
  const userId = useSession((s) => s.currentUser?.id ?? 'stf-ramesh')
  // What this person may do here: in a dev-switcher session, everything the mock's exam cell did.
  const canModerate = useCan('academics.marks.moderate') || !api
  const canApprove = useCan('academics.marks.approve') || !api
  const canPublish = useCan('academics.results.publish')
  // The paper's class, marks and trail from the API before the table shows (read again at every opening).
  const loader = usePaperMarksLoader(exam.id, sectionId, subjectId)
  useEffect(() => {
    if (open && api) void queryClient.invalidateQueries({ queryKey: examsKeys.paper(exam.id, sectionId, subjectId) })
  }, [open, api, queryClient, exam.id, sectionId, subjectId])

  const cell = getPaperStatus(exam.id, sectionId, subjectId)
  const rows = getMarks(exam.id, sectionId, subjectId)
  const trail = getMarkModerations(exam.id, sectionId, subjectId)
  const max = exam.subjects.find((s) => s.subjectId === subjectId)?.maxMarks ?? 100
  const label = `${sectionLabel(sectionId)} ${subjectShort(subjectId)}`
  const sub = cell.submission
  const teacher = paperTeacher(sectionId, subjectId, sub?.by).name
  // Times are read against the school's day as the server gave it (the demo school's fixed day).
  const today = (api ? cachedExamsToday() : null) || TODAY_ISO
  // A published paper takes a correction from the exam cell in a signed-in session; an approved one is reopened first.
  const correcting = api && cell.status === 'published' && canModerate
  const readOnly = cell.status === 'moderated' || (cell.status === 'published' && !correcting) || (api && cell.status === 'submitted' && !canModerate)
  const entering = cell.status === 'draft' || cell.status === 'not_started'
  // On a paper the teacher still has, the exam cell fills blanks only (signed-in sessions): a mark she entered is
  // hers until she submits, after which changing it needs a reason and is recorded.
  const lockedEntry = api && entering

  // The table shows the saved marks with this panel's unsaved edits over them. `seen` remembers the saved mark each
  // edit was made on: that is what the server is told the change was made over.
  const saved = Object.fromEntries(rows.map((r) => [r.studentId, textOf(r)]))
  const [edits, setEdits] = useState<Record<string, string>>({})
  const seen = useRef<Record<string, MarkValue | null>>({})
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const resetEdits = () => {
    setEdits({})
    seen.current = {}
    setReason('')
    setTried(false)
  }
  useEffect(() => {
    if (open) resetEdits()
    // Reset whenever a paper is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sectionId, subjectId])

  // On a paper the teacher still has, a mark that is saved is shown as saved and can't be edited here: an edit made
  // while it was still blank is dropped once someone (the teacher) has entered it.
  const valueAt = (studentId: string) => (lockedEntry && saved[studentId] ? saved[studentId] : (edits[studentId] ?? saved[studentId] ?? ''))
  const entries = rows.map((r) => ({ row: r, raw: valueAt(r.studentId), entry: parseEntry(valueAt(r.studentId), max) }))
  const scored = entries.flatMap((e) => (e.entry.kind === 'ok' ? [e.entry.value] : []))
  const blanks = entries.filter((e) => e.entry.kind === 'empty').length
  const invalid = entries.filter((e) => e.entry.kind === 'error').length
  const absent = entries.filter((e) => e.entry.kind === 'absent').length
  const changedEntries = entries.filter((e) => norm(e.raw) !== norm(saved[e.row.studentId] ?? ''))
  const changed = changedEntries.length
  const avg = scored.length ? scored.reduce((a, v) => a + v, 0) / scored.length : null
  // A change to a locked paper (submitted or published) says why.
  const needsReason = api && changed > 0 && !entering
  const reasonOk = reason.trim().length >= MIN_MODERATION_REASON

  function edit(studentId: string, raw: string) {
    if (!(studentId in seen.current)) {
      const row = rows.find((r) => r.studentId === studentId)
      seen.current[studentId] = row ? valueOf(row) : null
    }
    setEdits((v) => ({ ...v, [studentId]: raw }))
  }

  /** The changed rows as the API takes them (a blank is never sent: a locked paper has none to make, a draft's stay). */
  const changedRows = (): SeenMark[] =>
    changedEntries.flatMap((e) =>
      e.entry.kind === 'ok' || e.entry.kind === 'absent'
        ? [
            {
              studentId: e.row.studentId,
              marks: e.entry.kind === 'ok' ? e.entry.value : null,
              absent: e.entry.kind === 'absent',
              // What was saved when the edit began (null is an answer too: the student had no mark then).
              seen: e.row.studentId in seen.current ? seen.current[e.row.studentId] : valueOf(e.row),
            },
          ]
        : [],
    )

  /** What a refused write tells the person: a mark changed under them, the paper moved on, or the server's own words. */
  function refused(error: unknown, title: string) {
    if (isMarksChanged(error)) {
      // The table now shows what is saved; their edits stay, to be made again on the marks as they are.
      seen.current = {}
      toast.error('A mark changed since you opened this paper', { description: 'The table shows the marks as they are now. Check your changes against them, then save again.' })
    } else if (isMovedOn(error)) {
      resetEdits()
      toast.error(title, { description: actionErrorMessage(error) })
    } else toast.error(title, { description: actionErrorMessage(error) })
  }

  function validate(): boolean {
    setTried(true)
    if (blanks || invalid) {
      toast.error(invalid ? `${invalid} ${invalid === 1 ? 'mark needs' : 'marks need'} fixing` : `${blanks} blank ${blanks === 1 ? 'mark' : 'marks'}`, {
        description: 'Enter marks, or AB for absent, for every student before you approve.',
      })
      return false
    }
    if (needsReason && !reasonOk) {
      toast.error('Say why the marks changed', { description: 'The reason is kept with each change, for the teacher and the audit log.' })
      return false
    }
    return true
  }

  async function approve() {
    if (!validate()) return
    const done = () => {
      onOpenChange(false)
      toast.success('Paper approved', { description: `${label} · ${changed ? `${changed} ${changed === 1 ? 'mark' : 'marks'} changed` : 'marks unchanged'} · locked for ${teacher}` })
    }
    if (!api) {
      const marks: Mark[] = entries.map((e) => ({ examId: exam.id, studentId: e.row.studentId, subjectId, marks: e.entry.kind === 'ok' ? e.entry.value : null, absent: e.entry.kind === 'absent' }))
      moderatePaper({ examId: exam.id, sectionId, subjectId, marks, by: userId })
      done()
      return
    }
    const ref = { examId: exam.id, sectionId, subjectId }
    setBusy(true)
    try {
      let savedMarks = false
      try {
        if (entering) {
          // The teacher hasn't submitted: the exam cell's marks go in as marks entry, the paper is submitted on her
          // behalf, then approved. Each step is its own request; a refusal stops with the paper as the server has it.
          if (changed) {
            await actions.enterMarks(ref, changedRows())
            savedMarks = true
            resetEdits()
          }
          await actions.submitPaper({ ...ref, by: userId })
        } else if (changed) {
          await actions.moderateMarks(ref, reason.trim(), changedRows())
          savedMarks = true
          resetEdits()
        }
        await actions.approvePaper({ ...ref, by: userId })
        done()
      } catch (error) {
        // The marks may be in even though the approval isn't: say so, so nobody types them again.
        refused(error, savedMarks ? "The marks were saved, but the paper wasn't approved" : "The paper wasn't approved")
      }
    } catch (error) {
      refused(error, "The paper wasn't approved")
    } finally {
      setBusy(false)
    }
  }

  /** A published paper: the changed marks are saved as corrections (the report cards stay as issued). */
  async function saveCorrection() {
    if (!changed) return
    if (invalid || changedEntries.some((e) => e.entry.kind === 'empty')) {
      setTried(true)
      toast.error('A published mark is marks or AB', { description: 'A correction can change a mark, never clear it.' })
      return
    }
    if (!reasonOk) {
      setTried(true)
      toast.error('Say why the marks changed', { description: 'The reason is kept with each correction.' })
      return
    }
    setBusy(true)
    try {
      await actions.moderateMarks({ examId: exam.id, sectionId, subjectId }, reason.trim(), changedRows())
      resetEdits()
      toast.success(`${changed} ${changed === 1 ? 'mark' : 'marks'} corrected`, {
        description: canPublish ? `${label} · report cards are as issued until you reissue them (Report card preview)` : `${label} · report cards are as issued until they are reissued`,
      })
    } catch (error) {
      refused(error, "The correction wasn't saved")
    } finally {
      setBusy(false)
    }
  }

  function fillFrom(sheet: { rollNo: number; name: string; marks: number; studentId?: string; error?: string; absent?: boolean }[], fileName: string) {
    const check: string[] = []
    let filled = 0
    for (const r of sheet) {
      const student = rows.find((x) => x.student.rollNo === r.rollNo)
      if (!student || valueAt(student.studentId).trim()) continue
      if (!r.studentId) {
        check.push(`roll ${r.rollNo} (${r.name} isn't on the class list)`)
        continue
      }
      edit(r.studentId, r.absent ? 'AB' : String(r.marks))
      filled += 1
      if (r.error) check.push(`roll ${r.rollNo} (${r.marks} is above ${max})`)
    }
    setTried(true)
    toast.info(`Filled ${filled} ${filled === 1 ? 'mark' : 'marks'} from ${fileName}`, { description: check.length ? `Check ${check.join(' and ')}.` : 'Check them before you approve.' })
  }

  async function fillBlanks(file?: File) {
    if (!api) {
      fillFrom(getMarksImportPreview(exam.id, sectionId, subjectId), MARKS_IMPORT_FILE)
      return
    }
    if (!file) {
      fileInput.current?.click()
      return
    }
    setBusy(true)
    try {
      const preview = await previewMarksImport({ examId: exam.id, sectionId, subjectId, file })
      fillFrom(preview.rows, preview.fileName)
    } catch (error) {
      toast.error("The sheet couldn't be read", { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function sendBack() {
    const to = getStaff(sub?.by ?? '')?.name ?? teacherName(sub?.by) ?? teacher
    const done = () => {
      onOpenChange(false)
      toast.info(`Sent back to ${to}`, { description: `${label} · they can edit the marks again` })
    }
    if (!api) {
      decide({ examId: exam.id, sectionId, subjectId, decision: 'returned', by: userId })
      done()
      return
    }
    setBusy(true)
    try {
      // What was typed as the reason goes to the teacher with the paper; edits made here are not saved.
      await actions.sendBackPaper({ examId: exam.id, sectionId, subjectId, by: userId }, reason)
      done()
    } catch (error) {
      refused(error, "The paper wasn't sent back")
    } finally {
      setBusy(false)
    }
  }

  async function reopen() {
    setBusy(true)
    try {
      await actions.reopenPaper({ examId: exam.id, sectionId, subjectId })
      toast.info('Paper reopened', { description: `${label} · approve it again once it is right` })
    } catch (error) {
      refused(error, "The paper wasn't reopened")
    } finally {
      setBusy(false)
    }
  }

  function onKey(ev: KeyboardEvent<HTMLInputElement>, i: number) {
    const to = ev.key === 'Enter' || ev.key === 'ArrowDown' ? i + 1 : ev.key === 'ArrowUp' ? i - 1 : null
    if (to == null) return
    ev.preventDefault()
    document.querySelector<HTMLInputElement>(`[data-mark-index="${to}"]`)?.focus()
  }

  const decidedBy = sub?.decidedBy ? teacherName(sub.decidedBy) : sub?.decidedByRole === 'principal' ? 'the principal' : 'the exam cell'
  const note =
    cell.status === 'published'
      ? `Published to parents${getExamPublishedOn(exam.id) ? ` on ${formatDate(parseISODate(getExamPublishedOn(exam.id)!))}` : ''}. ${
          correcting ? 'A mark found wrong can still be corrected here, with a reason; report cards stay as issued until they are reissued.' : 'These marks are read-only.'
        }`
      : cell.status === 'moderated'
        ? `${sub?.decidedByRole === 'principal' ? 'Approved' : 'Moderated'} by ${decidedBy}. Teachers can't change these marks.${api && canApprove ? ' Reopen the paper to change a mark or send it back.' : ''}`
        : cell.status === 'submitted'
          ? sub
            ? `Submitted by ${getStaff(sub.by)?.name ?? teacher}, ${formatDateTime(sub.at, today)}. Check the marks, change any that need it, then approve.`
            : `All ${cell.total} marks are in from ${teacher}. Check them, change any that need it, then approve.`
          : cell.status === 'draft'
            ? `${teacher} hasn't submitted this paper: ${cell.entered} of ${cell.total} marks are in. Remind them, or fill the blanks from their marks sheet and approve it yourself.${lockedEntry ? ' The marks already entered are theirs until the paper is submitted.' : ''}`
            : `No marks yet from ${teacher}. Remind them, or fill the marks in from their sheet and approve.`

  const loading = api && loader.status === 'pending'
  const failed = api && loader.status === 'error'

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title={label}
      description={`${exam.name} · out of ${max} · ${teacher}`}
      footer={
        loading || failed ? (
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        ) : correcting ? (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button onClick={saveCorrection} disabled={busy || !changed || yearLock.blocked}>
              <Save />
              Save correction
            </Button>
          </>
        ) : readOnly ? (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            {api && cell.status === 'moderated' && canApprove && (
              <Button variant="outline" onClick={reopen} disabled={busy || yearLock.blocked}>
                <RotateCcw />
                Reopen
              </Button>
            )}
          </>
        ) : (
          <>
            <YearLockHint lock={yearLock} />
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {sub && sub.status !== 'approved' && canApprove && (
              <Button variant="outline" onClick={sendBack} disabled={busy || yearLock.blocked}>
                <Undo2 />
                Send back
              </Button>
            )}
            {canApprove && (
              <Button onClick={approve} disabled={busy || yearLock.blocked}>
                <CheckCircle2 />
                Approve
              </Button>
            )}
          </>
        )
      }
    >
      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading the paper">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      ) : failed ? (
        <EmptyState compact module="aca" title="This paper didn't load" description="Check the connection, then try again." action={{ label: 'Try again', onClick: loader.retry }} />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start gap-3 rounded-card bg-paper2 px-4 py-3">
            <PaperPill status={cell.status} size="md" />
            <p className="min-w-0 flex-1 text-sm text-ink2">{note}</p>
          </div>

          {!readOnly && entering && (
            <div className="flex flex-wrap gap-2">
              {/* A nudge has no API yet: in a signed-in session the button would only pretend. */}
              {!api && (
                <Button variant="outline" onClick={() => toast.success('Teacher nudged', { description: `${teacher} · ${exam.name} · ${label} marks` })}>
                  <Bell />
                  Nudge teacher
                </Button>
              )}
              <Button variant="outline" onClick={() => void fillBlanks()} disabled={!blanks || busy || yearLock.blocked}>
                <FileSpreadsheet />
                Fill blanks from marks sheet
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept=".xlsx,.csv"
                className="sr-only"
                tabIndex={-1}
                aria-label="Marks sheet (.xlsx or .csv)"
                onChange={(ev) => {
                  const file = ev.target.files?.[0]
                  ev.target.value = ''
                  if (file) void fillBlanks(file)
                }}
              />
            </div>
          )}

          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Figure label="Average" value={avg == null ? '—' : `${round1(avg)} / ${max}`} />
            <Figure label="Highest" value={scored.length ? String(Math.max(...scored)) : '—'} />
            <Figure label="Lowest" value={scored.length ? String(Math.min(...scored)) : '—'} />
            <Figure label="Absent · blank" value={`${absent} · ${blanks}`} tone={blanks && tried ? 'text-bad' : undefined} />
          </dl>

          {api && !readOnly && !entering && (
            <div>
              <label htmlFor="moderation-reason" className="mb-1 block text-xs font-semibold text-ink2">
                {correcting ? 'Reason for the correction' : 'Reason'}
                <span className="font-normal text-ink3"> · {correcting ? 'kept with each corrected mark' : 'needed when you change a mark; goes to the teacher when you send the paper back'}</span>
              </label>
              <Input
                id="moderation-reason"
                value={reason}
                maxLength={MAX_MODERATION_REASON}
                onChange={(ev) => setReason(ev.target.value)}
                aria-invalid={(tried && needsReason && !reasonOk) || undefined}
                className={cn(tried && needsReason && !reasonOk && 'ring-2 ring-bad')}
                placeholder="e.g. Totalling error on page 2"
              />
              {tried && needsReason && !reasonOk && <p className="mt-0.5 text-xs font-medium text-bad">Say why the marks changed.</p>}
            </div>
          )}

          <div className="overflow-hidden rounded-card ring-1 ring-line ring-inset">
            <table className="w-full text-sm">
              <caption className="sr-only">
                {label} marks, out of {max}
              </caption>
              <thead className="bg-paper2">
                <tr className="text-left text-xs text-ink2">
                  <th scope="col" className="w-14 px-3 py-2 text-right font-bold">
                    Roll
                  </th>
                  <th scope="col" className="px-3 py-2 font-bold">
                    Student
                  </th>
                  <th scope="col" className="w-44 px-3 py-2 font-bold">
                    Marks (AB = absent)
                  </th>
                  <th scope="col" className="w-20 px-3 py-2 font-bold">
                    Grade
                  </th>
                </tr>
              </thead>
              <tbody>
                {entries.map(({ row, raw, entry }, i) => {
                  const was = saved[row.studentId] ?? ''
                  const isChanged = norm(raw) !== norm(was)
                  const showError = entry.kind === 'error' || (tried && entry.kind === 'empty')
                  return (
                    <tr key={row.studentId} className={cn('border-t border-line', isChanged && 'bg-aca-tint/50')}>
                      <td className="px-3 py-1.5 text-right text-ink3 tabular-nums">{row.student.rollNo}</td>
                      <td className="px-3 py-1.5 font-medium text-ink">
                        {row.student.firstName} {row.student.lastName}
                      </td>
                      <td className="px-3 py-1.5">
                        {readOnly || (lockedEntry && was !== '') ? (
                          <span className="font-semibold text-ink tabular-nums">{raw || '—'}</span>
                        ) : (
                          <div>
                            <div className="flex items-center gap-2">
                              <Input
                                data-mark-index={i}
                                aria-label={`Marks for ${row.student.firstName} ${row.student.lastName}, roll ${row.student.rollNo}`}
                                aria-invalid={showError || undefined}
                                className={cn('h-8 w-20 text-right tabular-nums', showError && 'ring-2 ring-bad')}
                                value={raw}
                                onChange={(ev) => edit(row.studentId, ev.target.value)}
                                onKeyDown={(ev) => onKey(ev, i)}
                              />
                              {isChanged && <span className="text-xs text-ink3">was {was || 'blank'}</span>}
                            </div>
                            {entry.kind === 'error' && <p className="mt-0.5 text-xs font-medium text-bad">{entry.message}</p>}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-1.5">
                        {entry.kind === 'ok' ? (
                          <StatusPill size="sm" variant={gradeVariant(gradeOf(entry.value, max))}>
                            {gradeOf(entry.value, max)}
                          </StatusPill>
                        ) : entry.kind === 'absent' ? (
                          <span className="text-xs text-ink3">Absent</span>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {trail.length > 0 && (
            <section aria-label="Changes made by the exam cell">
              <h3 className="mb-1.5 text-xs font-bold text-ink2">
                Changed by the exam cell <span className="font-normal text-ink3">· {trail.length} · the teacher sees these too</span>
              </h3>
              <ul className="divide-y divide-line rounded-card text-sm ring-1 ring-line ring-inset">
                {trail.map((m) => {
                  const student = rows.find((r) => r.studentId === m.studentId)?.student
                  return (
                    <li key={m.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2">
                      <span className="font-medium text-ink">{student ? `${student.rollNo}. ${student.firstName} ${student.lastName}` : 'A student no longer in the class'}</span>
                      <span className="font-semibold text-ink tabular-nums">
                        {m.from ?? 'no mark'} → {m.to}
                      </span>
                      <StatusPill size="sm" variant="neutral">
                        {m.kind === 'correction' ? 'Correction after publishing' : 'Moderation'}
                      </StatusPill>
                      <span className="w-full text-xs text-ink3">
                        {m.reason} · {m.by ? teacherName(m.by) : 'the exam cell'}, {formatDateTime(m.at, today)}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
        </div>
      )}
    </SidePanel>
  )
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-card bg-paper2 p-3">
      <dt className="text-xs font-semibold text-ink3">{label}</dt>
      <dd className={cn('mt-1 text-lg font-extrabold text-ink tabular-nums', tone)}>{value}</dd>
    </div>
  )
}
