import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Printer, RefreshCw, Save } from 'lucide-react'
import { MIN_MODERATION_REASON, MAX_MODERATION_REASON } from '@shared/exams'
import { gradeFor } from '@shared/onboarding-catalog'
import { gradingScaleText, MAX_REPORT_REMARK } from '@shared/report-cards'
import { cn } from '@/lib/utils'
import { formatDate, formatDayMonth, parseISODate } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { CO_SCHOLASTIC_SCALE, fullName, getReportCard, getReportCardRoster, getStudent, getSubject, school, sectionLabel, type Exam } from '@/mock'
import { gradeOfPct } from '@/data/exams/grading'
import { useModerationActions } from '@/data/exams/moderation-actions'
import { useSectionCardsLoader } from '@/data/exams/results-loaders'
import type { ReportCardView } from '@/data/exams/results-read'
import { actionErrorMessage } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import { useDataStore, useSession } from '@/store'
import { Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field } from '../students/studentsUi'
import { round1 } from '@/pages/staff/marks/grading'

const DEMO_STUDENT = 'stu-rahul'

/**
 * Report card template preview: an A4 CBSE-style card for one student (Rahul by default), with "Print run".
 *
 * In a signed-in session (Prompt 26) the cards come from the API: before publishing a preview from the marks as they
 * are (the class teacher's remark can still be written here), after it the frozen cards. A card whose marks were
 * corrected since it was issued says so, and can be reissued with a reason.
 */
export function ReportCardDialog({ open, onOpenChange, exam }: { open: boolean; onOpenChange: (open: boolean) => void; exam: Exam }) {
  const navigate = useNavigate()
  const api = useDataSource() === 'api'
  const canPublish = useCan('academics.results.publish')
  const canNote = useCan('academics.marks.enter')
  const actions = useModerationActions()
  const firstSection = () => {
    const rahul = getStudent(DEMO_STUDENT)
    return rahul && exam.sectionIds.includes(rahul.sectionId) ? rahul.sectionId : (exam.sectionIds[0] ?? '')
  }
  const [sectionId, setSectionId] = useState(firstSection)
  const [chosenId, setChosenId] = useState('')
  const [remark, setRemark] = useState<string | null>(null)
  const [reason, setReason] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setSectionId(firstSection())
    setChosenId('')
    setRemark(null)
    setReason(null)
    // Back to Rahul whenever the preview opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, exam.id])

  // The class's cards from the API while the dialog is open (a preview follows the marks: read at every opening).
  const loader = useSectionCardsLoader(exam.id, sectionId, open)
  const roster = getReportCardRoster(exam.id, sectionId)
  // Rahul first in his class (the demo's card), otherwise the first roll number, until someone is chosen.
  const studentId = roster.some((s) => s.id === chosenId) ? chosenId : (roster.find((s) => s.id === DEMO_STUDENT)?.id ?? roster[0]?.id ?? '')
  const card = studentId ? getReportCard(studentId, exam.id) : undefined
  const loading = api && loader.status === 'pending'

  async function saveRemark() {
    if (remark === null || !card) return
    setBusy(true)
    try {
      await actions.saveReportCardRemark(exam.id, studentId, remark.trim())
      setRemark(null)
      toast.success('Remark saved', { description: `${fullName(card.student)} · it prints on the report card` })
    } catch (error) {
      toast.error("The remark wasn't saved", { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function reissue() {
    if (reason === null || !card) return
    if (reason.trim().length < MIN_MODERATION_REASON) {
      toast.error('Say why the card is reissued', { description: 'The reason is kept with the new version.' })
      return
    }
    setBusy(true)
    try {
      const done = await actions.reissueReportCards(exam.id, [studentId], reason.trim())
      setReason(null)
      if (done.reissued) toast.success('Report card reissued', { description: `${fullName(card.student)} · the family sees the corrected card and is told` })
      else toast.info('Nothing to reissue', { description: 'The card already matches the marks.' })
    } catch (error) {
      toast.error("The card wasn't reissued", { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Report card preview"
      description={`${exam.name} · ${card?.school?.board || 'CBSE'} format · A4`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={() => navigate(`/print/report-card/${studentId}/${exam.id}${api ? `?section=${encodeURIComponent(sectionId)}` : ''}`)} disabled={!card}>
            <Printer />
            Print run
          </Button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="Class" htmlFor="rc-class" className="w-28">
          <Select
            value={sectionId}
            onValueChange={(v) => {
              setSectionId(v)
              setChosenId('')
              setRemark(null)
              setReason(null)
            }}
          >
            <SelectTrigger id="rc-class" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {exam.sectionIds.map((id) => (
                <SelectItem key={id} value={id}>
                  {sectionLabel(id)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Student" htmlFor="rc-student" className="min-w-0 flex-1">
          <Select
            value={studentId}
            onValueChange={(v) => {
              setChosenId(v)
              setRemark(null)
              setReason(null)
            }}
          >
            <SelectTrigger id="rc-student" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {roster.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.rollNo}. {fullName(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {card && !card.published && <StatusPill variant="warn">Preview · results not published</StatusPill>}
        {card?.outdated && <StatusPill variant="warn">Marks corrected since this card was issued</StatusPill>}
      </div>

      {/* Signed-in sessions: the class teacher's remark until publishing, and a reissue after a correction. */}
      {api && card && !card.published && canNote && (
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <Field label="Class teacher's remark" htmlFor="rc-remark" className="min-w-0 flex-1" hint="Printed on the card. It is final once results are published.">
            <Input id="rc-remark" value={remark ?? card.remark} maxLength={MAX_REPORT_REMARK} onChange={(ev) => setRemark(ev.target.value)} placeholder="e.g. Has had a confident term and reads fluently." />
          </Field>
          <Button variant="outline" onClick={saveRemark} disabled={busy || remark === null || remark.trim() === card.remark} className="mb-6">
            <Save />
            Save remark
          </Button>
        </div>
      )}
      {api && card?.outdated && canPublish && (
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <Field label="Reason for reissuing" htmlFor="rc-reissue" className="min-w-0 flex-1" hint="The card below is as the family has it. Reissuing gives them a new version from the corrected marks, and tells them.">
            <Input id="rc-reissue" value={reason ?? ''} maxLength={MAX_MODERATION_REASON} onChange={(ev) => setReason(ev.target.value)} placeholder="e.g. English answer sheet re-checked" />
          </Field>
          <Button variant="outline" onClick={reissue} disabled={busy || !reason?.trim()} className="mb-6">
            <RefreshCw />
            Reissue report card
          </Button>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-ink3" aria-busy="true">
          Loading the class's report cards…
        </p>
      ) : card ? (
        <ReportCardSheet card={card} exam={exam} />
      ) : api && loader.status === 'error' ? (
        <p className="text-sm text-ink3">
          The report cards didn't load.{' '}
          <button type="button" className="font-semibold text-role underline" onClick={loader.retry}>
            Try again
          </button>
        </p>
      ) : (
        <p className="text-sm text-ink3">{api ? 'There are no report cards for this class yet: it has no students with papers in this exam.' : 'Choose a student to preview their report card.'}</p>
      )}
    </Dialog>
  )
}

type Card = ReportCardView

/** The A4 CBSE-style sheet itself. Also printed at /print/report-card/:studentId/:examId, which drops the preview framing. */
export function ReportCardSheet({ card, exam, className }: { card: Card; exam: Exam; className?: string }) {
  const { student, result } = card
  // A frozen card carries the school as it was when issued; the mock's card reads the mock school.
  // (The app's own crest stands in only for the demo school, whose crest it is; a real school's card has none until
  // its logo is frozen with the card.)
  const profileLogo = useDataStore((s) => s.schoolProfile.logoUrl)
  const demo = useSession((s) => s.school?.subdomain) === DEMO_SCHOOL
  const head = card.school ? { ...card.school, logoUrl: card.school.logoUrl ?? (demo ? profileLogo : null) } : school
  const scheme = card.gradingScheme ?? 'cbse'
  const fullMax = result.rows.reduce((a, r) => a + r.maxMarks, 0)
  const marked = result.rows.filter((r) => r.marks != null).length
  const details: [string, string][] = [
    ["Student's name", fullName(student)],
    ['Class and section', card.classLabel ?? sectionLabel(student.sectionId)],
    ['Roll no', student.rollNo ? String(student.rollNo) : '—'],
    ['Admission no', student.admissionNo],
    ['Date of birth', student.dob ? formatDate(parseISODate(student.dob), { year: true }) : '—'],
    ["Father's name", card.father ?? '—'],
    ["Mother's name", card.mother ?? '—'],
    ['Class teacher', card.classTeacher ?? '—'],
  ]
  const cellCls = 'border border-ink/25 px-2.5 py-1.5'

  return (
    <article
      aria-label={`Report card for ${fullName(student)}`}
      className={cn('mx-auto aspect-[210/297] w-full bg-paper px-7 py-6 text-[11.5px] leading-snug text-ink shadow-sm ring-1 ring-line', className)}
    >
      <header className="flex items-center gap-4 border-b-2 border-ink pb-3">
        {head.logoUrl ? <img src={head.logoUrl} alt="" className="size-14 shrink-0" /> : <div className="size-14 shrink-0" aria-hidden />}
        <div className="min-w-0 flex-1 text-center">
          <p className="text-lg font-extrabold tracking-wide uppercase">{head.name}</p>
          <p className="text-ink2">{head.address}</p>
          <p className="text-ink3">
            {head.board ? `Affiliated to ${head.board}${head.board === 'CBSE' ? ', New Delhi' : ''} · ` : ''}Academic year {head.academicYear}
          </p>
        </div>
        <div className="size-14 shrink-0" aria-hidden />
      </header>

      <p className="mt-3 rounded-sm bg-aca-tint py-1.5 text-center text-[12.5px] font-bold tracking-wide text-aca uppercase">
        Report card · {exam.name} ({exam.term})
      </p>

      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1">
        {details.map(([k, v]) => (
          <div key={k} className="flex gap-2 border-b border-dotted border-ink/25 py-0.5">
            <dt className="w-32 shrink-0 text-ink3">{k}</dt>
            <dd className="font-semibold">{v}</dd>
          </div>
        ))}
      </dl>

      <h2 className="mt-4 mb-1.5 text-[12px] font-bold uppercase">Part A · Scholastic areas</h2>
      <table className="w-full border-collapse">
        <thead>
          <tr className="bg-paper2 text-left">
            <th scope="col" className={cellCls}>
              Subject
            </th>
            <th scope="col" className={`${cellCls} text-right`}>
              Max marks
            </th>
            <th scope="col" className={`${cellCls} text-right`}>
              Marks obtained
            </th>
            <th scope="col" className={`${cellCls} text-center`}>
              Grade
            </th>
          </tr>
        </thead>
        <tbody>
          {result.rows.map((r) => (
            <tr key={r.subjectId}>
              <td className={cellCls}>{r.name ?? getSubject(r.subjectId)?.name ?? r.subjectId}</td>
              <td className={`${cellCls} text-right tabular-nums`}>{r.maxMarks}</td>
              <td className={`${cellCls} text-right font-semibold tabular-nums`}>{r.absent ? 'AB' : r.marks != null ? r.marks : '—'}</td>
              <td className={`${cellCls} text-center font-semibold`}>{r.marks != null ? (r.grade ?? gradeOfPct((r.marks / r.maxMarks) * 100)) : r.absent ? 'AB' : '—'}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-bold">
            <td className={cellCls}>Total</td>
            <td className={`${cellCls} text-right tabular-nums`}>{fullMax}</td>
            <td className={`${cellCls} text-right tabular-nums`}>{result.total}</td>
            <td className={`${cellCls} text-center`}>{result.pct != null ? gradeFor(scheme, result.pct) : '—'}</td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-1.5 flex flex-wrap gap-x-5 text-ink2">
        <span>
          Percentage <b className="text-ink tabular-nums">{result.pct != null ? `${round1(result.pct)}%` : '—'}</b>
        </span>
        <span>
          Rank in class <b className="text-ink tabular-nums">{result.rank ? `${result.rank} of ${result.rankOf} ranked` : '—'}</b>
          {/* The rank is among students with marks in every paper; the class may be larger. */}
          {result.classSize != null && <span className="text-ink3"> · class of {result.classSize}; a student absent from a paper is not ranked</span>}
        </span>
        {marked < result.rows.length && <span className="text-ink3">{result.rows.length - marked} papers not marked yet; the percentage counts marked papers only</span>}
      </p>

      <div className="mt-4 grid grid-cols-2 gap-5">
        <div>
          <h2 className="mb-1.5 text-[12px] font-bold uppercase">Part B · Co-scholastic areas</h2>
          {card.coScholastic.length ? (
            <>
              <table className="w-full border-collapse">
                <tbody>
                  {card.coScholastic.map((c) => (
                    <tr key={c.area}>
                      <td className={cellCls}>{c.area}</td>
                      <td className={`${cellCls} w-14 text-center font-semibold`}>{c.grade}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-[10.5px] text-ink3">{CO_SCHOLASTIC_SCALE}</p>
            </>
          ) : (
            <p className="border border-ink/25 px-2.5 py-2 text-ink3">Not graded for this exam.</p>
          )}
        </div>
        <div>
          <h2 className="mb-1.5 text-[12px] font-bold uppercase">Attendance</h2>
          <p className="border border-ink/25 px-2.5 py-2">
            {card.attendance.working > 0 && card.attendance.pct != null ? (
              <>
                <b className="text-[13px] tabular-nums">
                  {card.attendance.attended} of {card.attendance.working} days
                </b>{' '}
                · {card.attendance.pct}%
                {card.attendance.from && card.attendance.to && (
                  <span className="block text-ink3">
                    {formatDayMonth(parseISODate(card.attendance.from))} to {formatDayMonth(parseISODate(card.attendance.to))}
                  </span>
                )}
              </>
            ) : (
              <span className="text-ink3">No attendance register on record.</span>
            )}
          </p>
          <h2 className="mt-3 mb-1.5 text-[12px] font-bold uppercase">Class teacher's remark</h2>
          <p className="min-h-12 border border-ink/25 px-2.5 py-2 italic">{card.remark}</p>
        </div>
      </div>

      <p className="mt-3 text-[10.5px] text-ink3">Grading scale (scholastic): {gradingScaleText(scheme)}</p>
      {card.version != null && card.version > 1 && card.issuedAt && (
        <p className="mt-1 text-[10.5px] text-ink3">
          Reissued after a correction · version {card.version} · {formatDate(parseISODate(card.issuedAt.slice(0, 10)), { year: true })}
        </p>
      )}

      <footer className="mt-10 grid grid-cols-3 gap-6 text-center">
        {[
          ['Class teacher', card.classTeacher ?? ''],
          ['Principal', card.principal ?? ''],
          ['Parent or guardian', ''],
        ].map(([role, name]) => (
          <div key={role}>
            <div className="h-8 border-b border-ink/60" />
            <p className="mt-1 font-semibold">{role}</p>
            <p className="text-ink3">{name || ' '}</p>
          </div>
        ))}
      </footer>
    </article>
  )
}
