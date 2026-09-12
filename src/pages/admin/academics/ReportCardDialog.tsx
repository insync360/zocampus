import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDayMonth, parseISODate } from '@/lib/format'
import { cbseGrade } from '@/lib/grades'
import { CO_SCHOLASTIC_SCALE, fullName, getReportCard, getStudent, getStudentsBySection, getSubject, school, sectionLabel, type Exam } from '@/mock'
import { Dialog, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field } from '../students/studentsUi'
import { round1 } from '@/pages/staff/marks/grading'

const DEMO_STUDENT = 'stu-rahul'
const SCALE = 'A1 91–100 · A2 81–90 · B1 71–80 · B2 61–70 · C1 51–60 · C2 41–50 · D 33–40 · E below 33'

/** Report card template preview: an A4 CBSE-style card for one student (Rahul by default), with "Print run". */
export function ReportCardDialog({ open, onOpenChange, exam }: { open: boolean; onOpenChange: (open: boolean) => void; exam: Exam }) {
  const navigate = useNavigate()
  const firstSection = () => {
    const rahul = getStudent(DEMO_STUDENT)
    return rahul && exam.sectionIds.includes(rahul.sectionId) ? rahul.sectionId : (exam.sectionIds[0] ?? '')
  }
  const firstStudent = (sec: string) => {
    const roster = getStudentsBySection(sec)
    return roster.find((s) => s.id === DEMO_STUDENT)?.id ?? roster[0]?.id ?? ''
  }
  const [sectionId, setSectionId] = useState(firstSection)
  const [studentId, setStudentId] = useState(() => firstStudent(firstSection()))
  useEffect(() => {
    if (!open) return
    const sec = firstSection()
    setSectionId(sec)
    setStudentId(firstStudent(sec))
    // Back to Rahul whenever the preview opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, exam.id])

  const card = getReportCard(studentId, exam.id)
  const roster = getStudentsBySection(sectionId)

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Report card preview"
      description={`${exam.name} · CBSE format · A4`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={() => navigate(`/print/report-card/${studentId}/${exam.id}`)} disabled={!card}>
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
              setStudentId(firstStudent(v))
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
          <Select value={studentId} onValueChange={setStudentId}>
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
      </div>
      {card ? <ReportCardSheet card={card} exam={exam} /> : <p className="text-sm text-ink3">Choose a student to preview their report card.</p>}
    </Dialog>
  )
}

type Card = NonNullable<ReturnType<typeof getReportCard>>

/** The A4 CBSE-style sheet itself. Also printed at /print/report-card/:studentId/:examId, which drops the preview framing. */
export function ReportCardSheet({ card, exam, className }: { card: Card; exam: Exam; className?: string }) {
  const { student, result } = card
  const fullMax = result.rows.reduce((a, r) => a + r.maxMarks, 0)
  const marked = result.rows.filter((r) => r.marks != null).length
  const details: [string, string][] = [
    ["Student's name", fullName(student)],
    ['Class and section', sectionLabel(student.sectionId)],
    ['Roll no', String(student.rollNo)],
    ['Admission no', student.admissionNo],
    ['Date of birth', formatDate(parseISODate(student.dob), { year: true })],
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
        <img src={school.logoUrl} alt="" className="size-14 shrink-0" />
        <div className="min-w-0 flex-1 text-center">
          <p className="text-lg font-extrabold tracking-wide uppercase">{school.name}</p>
          <p className="text-ink2">{school.address}</p>
          <p className="text-ink3">
            Affiliated to {school.board}, New Delhi · Academic year {school.academicYear}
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
              <td className={cellCls}>{getSubject(r.subjectId)?.name ?? r.subjectId}</td>
              <td className={`${cellCls} text-right tabular-nums`}>{r.maxMarks}</td>
              <td className={`${cellCls} text-right font-semibold tabular-nums`}>{r.absent ? 'AB' : r.marks != null ? r.marks : '—'}</td>
              <td className={`${cellCls} text-center font-semibold`}>{r.marks != null ? cbseGrade((r.marks / r.maxMarks) * 100) : r.absent ? 'AB' : '—'}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-bold">
            <td className={cellCls}>Total</td>
            <td className={`${cellCls} text-right tabular-nums`}>{fullMax}</td>
            <td className={`${cellCls} text-right tabular-nums`}>{result.total}</td>
            <td className={`${cellCls} text-center`}>{result.pct != null ? cbseGrade(result.pct) : '—'}</td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-1.5 flex flex-wrap gap-x-5 text-ink2">
        <span>
          Percentage <b className="text-ink tabular-nums">{result.pct != null ? `${round1(result.pct)}%` : '—'}</b>
        </span>
        <span>
          Rank in class <b className="text-ink tabular-nums">{result.rank ? `${result.rank} of ${result.rankOf}` : '—'}</b>
        </span>
        {marked < result.rows.length && <span className="text-ink3">{result.rows.length - marked} papers not marked yet; the percentage counts marked papers only</span>}
      </p>

      <div className="mt-4 grid grid-cols-2 gap-5">
        <div>
          <h2 className="mb-1.5 text-[12px] font-bold uppercase">Part B · Co-scholastic areas</h2>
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
        </div>
        <div>
          <h2 className="mb-1.5 text-[12px] font-bold uppercase">Attendance</h2>
          <p className="border border-ink/25 px-2.5 py-2">
            <b className="text-[13px] tabular-nums">
              {card.attendance.attended} of {card.attendance.working} days
            </b>{' '}
            · {card.attendance.pct}%
            {card.attendance.from && card.attendance.to && (
              <span className="block text-ink3">
                {formatDayMonth(parseISODate(card.attendance.from))} to {formatDayMonth(parseISODate(card.attendance.to))}
              </span>
            )}
          </p>
          <h2 className="mt-3 mb-1.5 text-[12px] font-bold uppercase">Class teacher's remark</h2>
          <p className="min-h-12 border border-ink/25 px-2.5 py-2 italic">{card.remark}</p>
        </div>
      </div>

      <p className="mt-3 text-[10.5px] text-ink3">Grading scale (scholastic): {SCALE}</p>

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
