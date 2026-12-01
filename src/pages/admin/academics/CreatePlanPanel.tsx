import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDate, formatDayMonth, parseISODate } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  getSchoolSyllabus,
  getSectionSubjects,
  getSubject,
  getSubjectTeacher,
  getTeachersForSubject,
  getTimetableSections,
  schoolSections,
  sectionLabel,
  staff,
  subjects,
  subjectShort,
  TEACHING,
  TERMS,
  type Subject,
} from '@/mock'
import { newIdempotencyKey } from '@/lib/api'
import { useDataSource } from '@/data/source'
import { useAdminTimetableLoader } from '@/data/timetable/loaders'
import { useLearningActions } from '@/data/learning/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { SidePanel, StepIndicator, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Field } from '../students/studentsUi'
import { daysBetween, planUrl, spreadDates, teacherName } from './academicsUi'

const STEPS = ['Class', 'Term', 'Chapters', 'Dates', 'Preview']
const SECTIONS = [...schoolSections].sort((a, b) => Number(b.className) - Number(a.className) || a.sectionName.localeCompare(b.sectionName))
const PLAN_SUBJECTS = subjects.filter((s) => s.id !== 'sub-lib' && s.id !== 'sub-pe')
const DEFAULT_TERM = TERMS[1]
const MAX_CHAPTERS = 60

/** "1. Real Numbers" or "- Real Numbers" → "Real Numbers". Blank lines are dropped. */
const parseChapters = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/^\s*(\d+\s*[.)]|[-•*])\s*/, '').trim())
    .filter(Boolean)

/** Create plan: class + subject + teacher → term dates → chapters (one per line) → spread dates → preview → create. */
export function CreatePlanPanel({ open, initialSectionId = '', initialSubjectId = '', onOpenChange, onCreated }: { open: boolean; initialSectionId?: string; initialSubjectId?: string; onOpenChange: (open: boolean) => void; onCreated: (planId: string) => void }) {
  const { addSyllabusPlan } = useLearningActions()
  // Prompt 24: in an API session the classes, subjects and teachers come from the school's timetable (the API's).
  const fromApi = useDataSource() === 'api'
  useAdminTimetableLoader()
  const [creating, setCreating] = useState(false)
  const [createKey, setCreateKey] = useState(newIdempotencyKey)
  const [step, setStep] = useState(0)
  const [sectionId, setSectionId] = useState('')
  const [subjectId, setSubjectId] = useState('')
  const [teacherId, setTeacherId] = useState('')
  const [term, setTerm] = useState<string>(DEFAULT_TERM.name)
  const [start, setStart] = useState<string>(DEFAULT_TERM.start)
  const [end, setEnd] = useState<string>(DEFAULT_TERM.end)
  const [text, setText] = useState('')
  const [spread, setSpread] = useState(true)
  const [tried, setTried] = useState(false)

  useEffect(() => {
    if (!open) return
    setCreateKey(newIdempotencyKey())
    setStep(0)
    setSectionId(initialSectionId)
    setSubjectId(initialSubjectId)
    setTeacherId(teacherFor(initialSectionId, initialSubjectId) ?? '')
    setTerm(DEFAULT_TERM.name)
    setStart(DEFAULT_TERM.start)
    setEnd(DEFAULT_TERM.end)
    setText('')
    setSpread(true)
    setTried(false)
  }, [open])

  const label = sectionId && subjectId ? `${sectionLabel(sectionId)} ${subjectShort(subjectId)}` : ''
  const existing = sectionId && subjectId ? getSchoolSyllabus().find((r) => r.sectionId === sectionId && r.subjectId === subjectId) : undefined
  const sectionOptions = fromApi ? getTimetableSections() : SECTIONS
  const subjectOptions: Subject[] = fromApi
    ? sectionId
      ? getSectionSubjects(sectionId)
          .map((x) => getSubject(x.subjectId))
          .filter((x): x is Subject => Boolean(x) && x!.id !== 'sub-lib' && x!.id !== 'sub-pe')
      : []
    : PLAN_SUBJECTS
  const teachers = fromApi ? getTeachersForSubject(subjectId) : staff.filter((s) => s.type === 'teaching' && s.subjectIds.includes(subjectId))
  const teacherFor = (sec: string, sub: string) => (fromApi ? getSubjectTeacher(sec, sub) : TEACHING[sec]?.[sub])
  const fromTimetable = teacherFor(sectionId, subjectId)
  const titles = parseChapters(text)
  const dates = spread ? spreadDates(start, end, titles.length) : titles.map(() => ({ targetStart: start, targetEnd: end }))
  const termDays = start && end ? daysBetween(start, end) + 1 : 0

  const errors: Record<string, string>[] = [
    {
      section: sectionId ? '' : 'Choose a class.',
      subject: subjectId ? '' : 'Choose a subject.',
      teacher: teacherId || !subjectId ? '' : 'Choose the teacher.',
      existing: existing ? `${label} already has a plan.` : '',
    },
    {
      start: start ? '' : 'Choose the start date.',
      end: !end ? 'Choose the end date.' : start && end <= start ? 'The term must end after it starts.' : '',
    },
    { chapters: titles.length === 0 ? 'Paste at least one chapter.' : titles.length > MAX_CHAPTERS ? `A plan can have up to ${MAX_CHAPTERS} chapters.` : '' },
    {},
    {},
  ]
  const e = (k: string) => (tried ? errors[step][k] : '')

  function pickSection(v: string) {
    setSectionId(v)
    setTeacherId(teacherFor(v, subjectId) ?? '')
  }
  function pickSubject(v: string) {
    setSubjectId(v)
    setTeacherId(teacherFor(sectionId, v) ?? '')
  }
  function pickTerm(name: string) {
    const t = TERMS.find((x) => x.name === name)
    if (!t) return
    setTerm(t.name)
    setStart(t.start)
    setEnd(t.end)
  }

  function next() {
    setTried(true)
    if (Object.values(errors[step]).some(Boolean)) return
    setTried(false)
    setStep((s) => s + 1)
  }

  async function create() {
    if (creating) return
    setCreating(true)
    try {
      const plan = await addSyllabusPlan(
        {
          sectionId,
          subjectId,
          teacherId,
          chapters: titles.map((title, i) => ({ id: '', title, ...dates[i], progressPct: 0, status: 'not_started' as const })),
        },
        { idempotencyKey: createKey },
      )
      onOpenChange(false)
      toast.success('Plan created', { description: `${label} · ${titles.length} ${titles.length === 1 ? 'chapter' : 'chapters'} · ${teacherName(teacherId)}` })
      onCreated(plan.id)
    } catch (error) {
      toast.error("The plan wasn't created", { description: actionErrorMessage(error) })
    } finally {
      setCreating(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="Create plan"
      description={`Step ${step + 1} of ${STEPS.length} · ${STEPS[step]}`}
      footer={
        <>
          {step === 0 ? (
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          ) : (
            <Button variant="outline" onClick={() => setStep((s) => s - 1)}>
              Back
            </Button>
          )}
          {step < STEPS.length - 1 ? <Button onClick={next}>Next</Button> : <Button onClick={() => void create()} disabled={creating}>
              Create plan
            </Button>}
        </>
      }
    >
      <StepIndicator steps={STEPS} current={step} className="mb-6" />

      {step === 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Class" htmlFor="plan-class" error={e('section')}>
            <Select value={sectionId} onValueChange={pickSection}>
              <SelectTrigger id="plan-class" className="w-full">
                <SelectValue placeholder="Choose a class" />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {sectionOptions.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.className}-{s.sectionName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Subject" htmlFor="plan-subject" error={e('subject')}>
            <Select value={subjectId} onValueChange={pickSubject}>
              <SelectTrigger id="plan-subject" className="w-full">
                <SelectValue placeholder="Choose a subject" />
              </SelectTrigger>
              <SelectContent>
                {subjectOptions.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field
            label="Teacher"
            htmlFor="plan-teacher"
            className="col-span-2"
            error={e('teacher')}
            hint={fromTimetable && teacherId === fromTimetable ? 'Teaches this class on the timetable' : subjectId ? undefined : 'Choose the subject first'}
          >
            <Select value={teacherId} onValueChange={setTeacherId} disabled={!subjectId}>
              <SelectTrigger id="plan-teacher" className="w-full">
                <SelectValue placeholder="Choose the teacher" />
              </SelectTrigger>
              <SelectContent>
                {teachers.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name} · {t.designation}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {existing && (
            <p role="alert" className="col-span-2 rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
              {label} is already tracked ({existing.actualPct}% done).{' '}
              <Link to={planUrl(existing.id)} onClick={() => onOpenChange(false)} className="font-semibold text-role underline underline-offset-2">
                Open its plan
              </Link>{' '}
              or choose another class or subject.
            </p>
          )}
        </div>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-5">
          <div role="radiogroup" aria-label="Term" className="grid grid-cols-3 gap-3">
            {TERMS.map((t) => {
              const selected = term === t.name
              return (
                <button
                  key={t.name}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => pickTerm(t.name)}
                  className={cn(
                    'rounded-card px-4 py-3 text-left ring-1 transition-colors ring-inset',
                    selected ? 'bg-role-tint ring-2 ring-role' : 'bg-paper ring-line hover:bg-paper2',
                  )}
                >
                  <span className="block text-sm font-bold text-ink">{t.name}</span>
                  <span className="block text-xs text-ink3">{t.months}</span>
                </button>
              )
            })}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Starts" htmlFor="plan-start" error={e('start')}>
              <Input id="plan-start" type="date" value={start} onChange={(ev) => setStart(ev.target.value)} />
            </Field>
            <Field label="Ends" htmlFor="plan-end" error={e('end')}>
              <Input id="plan-end" type="date" value={end} min={start} onChange={(ev) => setEnd(ev.target.value)} />
            </Field>
          </div>
          <p className="text-sm text-ink3">
            {termDays > 0 ? `${termDays} days. ` : ''}Adjust the dates if this class starts or finishes the term late.
          </p>
        </div>
      )}

      {step === 2 && (
        <Field label="Chapters, one per line" htmlFor="plan-chapters" error={e('chapters')} hint={`${titles.length} ${titles.length === 1 ? 'chapter' : 'chapters'} · numbering like "1." is removed`}>
          <Textarea
            id="plan-chapters"
            rows={14}
            value={text}
            onChange={(ev) => setText(ev.target.value)}
            placeholder={'Paste the chapter list from the textbook, for example:\nChemical Reactions and Equations\nAcids, Bases and Salts\nMetals and Non-metals'}
            className="font-mono text-sm"
          />
        </Field>
      )}

      {step === 3 && (
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-4 rounded-card bg-paper2 px-4 py-3.5">
            <div>
              <label htmlFor="plan-spread" className="text-sm font-semibold text-ink">
                Spread target dates evenly across the term
              </label>
              <p className="mt-0.5 text-sm text-ink3">
                {spread
                  ? `About ${Math.max(1, Math.round(termDays / Math.max(titles.length, 1)))} days per chapter, one after another, from ${formatDayMonth(parseISODate(start))} to ${formatDayMonth(parseISODate(end))}.`
                  : 'Every chapter starts with the whole term as its target. Set each chapter’s dates on the plan page.'}
              </p>
            </div>
            <Switch id="plan-spread" checked={spread} onCheckedChange={setSpread} />
          </div>
          <ChapterPreview titles={titles.slice(0, 4)} dates={dates.slice(0, 4)} more={titles.length - 4} />
        </div>
      )}

      {step === 4 && (
        <div className="flex flex-col gap-5">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-card bg-paper2 px-4 py-3.5 text-sm">
            {[
              ['Class · subject', label],
              ['Teacher', teacherName(teacherId)],
              ['Term', `${term} · ${formatDate(parseISODate(start))} to ${formatDate(parseISODate(end))}`],
              ['Chapters', `${titles.length}, ${spread ? 'dates spread evenly' : 'whole term each'}`],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs font-semibold text-ink3">{k}</dt>
                <dd className="mt-0.5 font-semibold text-ink">{v}</dd>
              </div>
            ))}
          </dl>
          <ChapterPreview titles={titles} dates={dates} />
          <p className="text-sm text-ink3">{teacherName(teacherId)} sees the plan in Class → Syllabus and updates progress from there.</p>
        </div>
      )}
    </SidePanel>
  )
}

function ChapterPreview({ titles, dates, more = 0 }: { titles: string[]; dates: { targetStart: string; targetEnd: string }[]; more?: number }) {
  if (!titles.length) return null
  return (
    <div className="max-h-80 overflow-y-auto rounded-card ring-1 ring-line ring-inset">
      <table className="w-full text-sm">
        <caption className="sr-only">Chapters and target dates</caption>
        <thead className="sticky top-0 bg-paper2">
          <tr className="text-left text-xs text-ink2">
            <th scope="col" className="w-10 px-3 py-2 text-right font-bold">
              #
            </th>
            <th scope="col" className="px-3 py-2 font-bold">
              Chapter
            </th>
            <th scope="col" className="px-3 py-2 font-bold whitespace-nowrap">
              Target dates
            </th>
          </tr>
        </thead>
        <tbody>
          {titles.map((t, i) => (
            <tr key={`${i}-${t}`} className="border-t border-line">
              <td className="px-3 py-2 text-right text-ink3 tabular-nums">{i + 1}</td>
              <td className="px-3 py-2 text-ink">{t}</td>
              <td className="px-3 py-2 whitespace-nowrap text-ink2">
                {formatDayMonth(parseISODate(dates[i].targetStart))} – {formatDayMonth(parseISODate(dates[i].targetEnd))}
              </td>
            </tr>
          ))}
          {more > 0 && (
            <tr className="border-t border-line">
              <td />
              <td colSpan={2} className="px-3 py-2 text-ink3">
                and {more} more
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
