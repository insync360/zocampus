import { useEffect, useState, type KeyboardEvent } from 'react'
import { Bell, CheckCircle2, FileSpreadsheet, Undo2 } from 'lucide-react'
import { formatDate, formatDateTime, parseISODate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { getExamPublishedOn, getMarks, getMarksImportPreview, getPaperStatus, getStaff, MARKS_IMPORT_FILE, sectionLabel, subjectShort, TEACHING, TODAY_ISO, type Exam, type Mark } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { gradeOf, gradeVariant, parseMark, round1 } from '@/pages/staff/marks/grading'
import { PaperPill, teacherName } from './academicsUi'

type Entry = { kind: 'empty' } | { kind: 'absent' } | { kind: 'ok'; value: number } | { kind: 'error'; message: string }

/** "AB" (or "A") = absent; otherwise whole or half marks from 0 to max. */
function parseEntry(raw: string, max: number): Entry {
  if (/^\s*ab?\s*$/i.test(raw)) return { kind: 'absent' }
  const p = parseMark(raw, max)
  return p.state === 'ok' ? { kind: 'ok', value: p.value } : p.state === 'error' ? { kind: 'error', message: p.message } : { kind: 'empty' }
}
const norm = (raw: string) => (/^\s*ab?\s*$/i.test(raw) ? 'AB' : raw.trim())

/**
 * One paper (class × subject) for the exam cell: an editable marks table and "Approve". Papers the teacher hasn't
 * finished can be completed from their marks sheet. Moderated and published papers are read-only.
 */
export function ModerationPanel({ open, onOpenChange, exam, sectionId, subjectId }: { open: boolean; onOpenChange: (open: boolean) => void; exam: Exam; sectionId: string; subjectId: string }) {
  const moderatePaper = useDataStore((s) => s.moderatePaper)
  const decide = useDataStore((s) => s.decideMarkSubmission)
  const userId = useSession((s) => s.currentUser?.id ?? 'stf-ramesh')
  const cell = getPaperStatus(exam.id, sectionId, subjectId)
  const rows = getMarks(exam.id, sectionId, subjectId)
  const max = exam.subjects.find((s) => s.subjectId === subjectId)?.maxMarks ?? 100
  const label = `${sectionLabel(sectionId)} ${subjectShort(subjectId)}`
  const teacherId = TEACHING[sectionId]?.[subjectId]
  const teacher = teacherName(teacherId)
  const readOnly = cell.status === 'moderated' || cell.status === 'published'

  const saved = () => Object.fromEntries(rows.map((r) => [r.studentId, r.absent ? 'AB' : r.marks != null ? String(r.marks) : '']))
  const [values, setValues] = useState<Record<string, string>>(saved)
  const [original, setOriginal] = useState<Record<string, string>>(saved)
  const [tried, setTried] = useState(false)
  useEffect(() => {
    if (!open) return
    const v = saved()
    setValues(v)
    setOriginal(v)
    setTried(false)
    // Reset whenever a paper is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sectionId, subjectId])

  const entries = rows.map((r) => ({ row: r, raw: values[r.studentId] ?? '', entry: parseEntry(values[r.studentId] ?? '', max) }))
  const scored = entries.flatMap((e) => (e.entry.kind === 'ok' ? [e.entry.value] : []))
  const blanks = entries.filter((e) => e.entry.kind === 'empty').length
  const invalid = entries.filter((e) => e.entry.kind === 'error').length
  const absent = entries.filter((e) => e.entry.kind === 'absent').length
  const changed = entries.filter((e) => norm(e.raw) !== norm(original[e.row.studentId] ?? '')).length
  const avg = scored.length ? scored.reduce((a, v) => a + v, 0) / scored.length : null

  function approve() {
    setTried(true)
    if (blanks || invalid) {
      toast.error(invalid ? `${invalid} ${invalid === 1 ? 'mark needs' : 'marks need'} fixing` : `${blanks} blank ${blanks === 1 ? 'mark' : 'marks'}`, {
        description: 'Enter marks, or AB for absent, for every student before you approve.',
      })
      return
    }
    const marks: Mark[] = entries.map((e) => ({ examId: exam.id, studentId: e.row.studentId, subjectId, marks: e.entry.kind === 'ok' ? e.entry.value : null, absent: e.entry.kind === 'absent' }))
    moderatePaper({ examId: exam.id, sectionId, subjectId, marks, by: userId })
    onOpenChange(false)
    toast.success('Paper approved', { description: `${label} · ${changed ? `${changed} ${changed === 1 ? 'mark' : 'marks'} changed` : 'marks unchanged'} · locked for ${teacher}` })
  }

  function fillBlanks() {
    const sheet = getMarksImportPreview(exam.id, sectionId, subjectId)
    const next = { ...values }
    const check: string[] = []
    let filled = 0
    for (const r of sheet) {
      const student = rows.find((x) => x.student.rollNo === r.rollNo)
      if (!student || (next[student.studentId] ?? '').trim()) continue
      if (!r.studentId) {
        check.push(`roll ${r.rollNo} (${r.name} isn't on the class list)`)
        continue
      }
      next[r.studentId] = String(r.marks)
      filled += 1
      if (r.error) check.push(`roll ${r.rollNo} (${r.marks} is above ${max})`)
    }
    setValues(next)
    setTried(true)
    toast.info(`Filled ${filled} ${filled === 1 ? 'mark' : 'marks'} from ${MARKS_IMPORT_FILE}`, { description: check.length ? `Check ${check.join(' and ')}.` : 'Check them before you approve.' })
  }

  function sendBack() {
    decide({ examId: exam.id, sectionId, subjectId, decision: 'returned', by: userId })
    onOpenChange(false)
    toast.info(`Sent back to ${getStaff(cell.submission?.by ?? '')?.name ?? teacher}`, { description: `${label} · they can edit the marks again` })
  }

  function onKey(ev: KeyboardEvent<HTMLInputElement>, i: number) {
    const to = ev.key === 'Enter' || ev.key === 'ArrowDown' ? i + 1 : ev.key === 'ArrowUp' ? i - 1 : null
    if (to == null) return
    ev.preventDefault()
    document.querySelector<HTMLInputElement>(`[data-mark-index="${to}"]`)?.focus()
  }

  const sub = cell.submission
  const note =
    cell.status === 'published'
      ? `Published to parents${getExamPublishedOn(exam.id) ? ` on ${formatDate(parseISODate(getExamPublishedOn(exam.id)!))}` : ''}. These marks are read-only.`
      : cell.status === 'moderated'
        ? `Moderated by ${getStaff(sub?.decidedBy ?? '')?.name ?? 'the exam cell'}. Teachers can't change these marks.`
        : cell.status === 'submitted'
          ? sub
            ? `Submitted by ${getStaff(sub.by)?.name ?? teacher}, ${formatDateTime(sub.at, TODAY_ISO)}. Check the marks, change any that need it, then approve.`
            : `All ${cell.total} marks are in from ${teacher}. Check them, change any that need it, then approve.`
          : cell.status === 'draft'
            ? `${teacher} hasn't submitted this paper: ${cell.entered} of ${cell.total} marks are in. Remind them, or fill the blanks from their marks sheet and approve it yourself.`
            : `No marks yet from ${teacher}. Remind them, or fill the marks in from their sheet and approve.`

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title={label}
      description={`${exam.name} · out of ${max} · ${teacher}`}
      footer={
        readOnly ? (
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {sub && sub.status !== 'approved' && (
              <Button variant="outline" onClick={sendBack}>
                <Undo2 />
                Send back
              </Button>
            )}
            <Button onClick={approve}>
              <CheckCircle2 />
              Approve
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start gap-3 rounded-card bg-paper2 px-4 py-3">
          <PaperPill status={cell.status} size="md" />
          <p className="min-w-0 flex-1 text-sm text-ink2">{note}</p>
        </div>

        {!readOnly && (cell.status === 'draft' || cell.status === 'not_started') && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => toast.success('Teacher nudged', { description: `${teacher} · ${exam.name} · ${label} marks` })}>
              <Bell />
              Nudge teacher
            </Button>
            <Button variant="outline" onClick={fillBlanks} disabled={!blanks}>
              <FileSpreadsheet />
              Fill blanks from marks sheet
            </Button>
          </div>
        )}

        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Figure label="Average" value={avg == null ? '—' : `${round1(avg)} / ${max}`} />
          <Figure label="Highest" value={scored.length ? String(Math.max(...scored)) : '—'} />
          <Figure label="Lowest" value={scored.length ? String(Math.min(...scored)) : '—'} />
          <Figure label="Absent · blank" value={`${absent} · ${blanks}`} tone={blanks && tried ? 'text-bad' : undefined} />
        </dl>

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
                const was = original[row.studentId] ?? ''
                const isChanged = norm(raw) !== norm(was)
                const showError = entry.kind === 'error' || (tried && entry.kind === 'empty')
                return (
                  <tr key={row.studentId} className={cn('border-t border-line', isChanged && 'bg-aca-tint/50')}>
                    <td className="px-3 py-1.5 text-right text-ink3 tabular-nums">{row.student.rollNo}</td>
                    <td className="px-3 py-1.5 font-medium text-ink">
                      {row.student.firstName} {row.student.lastName}
                    </td>
                    <td className="px-3 py-1.5">
                      {readOnly ? (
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
                              onChange={(ev) => setValues((v) => ({ ...v, [row.studentId]: ev.target.value }))}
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
      </div>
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
