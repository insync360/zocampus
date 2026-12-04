import { useEffect, useRef, useState } from 'react'
import { CalendarRange, Plus, X } from 'lucide-react'
import { cleanSubjectName, MAX_SUBJECT_NAME, maxMarksProblem, subjectNameKey, subjectNameProblem } from '@shared/exam-subjects'
import { MAX_EXAM_SUBJECTS, MAX_PAPER_MARKS, type CreateExamSubject } from '@shared/exams'
import { formatDate, formatTime, parseISODate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { getAllExams, getHoliday, getSchoolSubjects, getStudentsBySection, getTimetableSections, sectionLabel, sections, subjects, TERMS, TODAY_ISO, type Subject } from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { newIdempotencyKey } from '@/lib/api'
import { useDataSource } from '@/data/source'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import { useAdminTimetableLoader } from '@/data/timetable/loaders'
import { useExamsActions } from '@/data/exams/actions'
import { useCommsActions } from '@/data/comms/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field } from '../students/studentsUi'
import { addDaysISO, sectionsText } from './academicsUi'

/** The demo's subjects (and, in a mock session, any typed in "Add subject" this session), less the library period. */
const examSubjectsOfDemo = () => [...subjects, ...useDataStore.getState().extraSubjects].filter((s) => s.id !== 'sub-lib')
/** The core papers, by subject code (a real school's subjects have the API's ids). */
const CORE_CODES = ['MAT', 'SCI', 'ENG', 'SST', 'HIN', 'KAN']
const isCore = (s: Subject) => CORE_CODES.includes(s.code)
const DEFAULT_TERM = TERMS[1]
/** Papers start after the morning assembly and register, 30 minutes into the day (school starts 8:30). */
const EXAM_START = '09:00'

type PaperRow = { on: boolean; max: string; date: string }
const blankRows = (list: Subject[]): Record<string, PaperRow> => Object.fromEntries(list.map((s) => [s.id, { on: isCore(s), max: isCore(s) ? '80' : '50', date: '' }]))
const NO_ROW: PaperRow = { on: false, max: '50', date: '' }
/** A subject typed in "Add subject" (not on the school's list): its name, max marks and date. */
type TypedRow = { key: number; name: string; max: string; date: string }

/** Closed: Sundays and school holidays. */
const closedReason = (iso: string) => (parseISODate(iso).getDay() === 0 ? 'Sunday' : getHoliday(iso))

/** The first school day on or after a date. */
function nextSchoolDay(iso: string) {
  let d = iso
  while (closedReason(d)) d = addDaysISO(d, 1)
  return d
}

/** Create exam: name, term, classes, subjects with max marks and dates, and "Send exam timetable to parents". */
export function CreateExamPanel({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (examId: string) => void }) {
  useLiveData()
  // Prompt 25: in an API session the exam is created on the server, and the timetable is a circular per class.
  const { addExam } = useExamsActions()
  const { sendCircular } = useCommsActions()
  const addAnnouncement = useDataStore((s) => s.addAnnouncement)
  const fromApi = useDataSource() === 'api'
  const demo = useSession((s) => s.school?.subdomain) === DEMO_SCHOOL
  useAdminTimetableLoader()
  // A real school's classes and subjects are its own (the API's); the demo keeps its four sample classes.
  const sectionOptions = fromApi && !demo ? getTimetableSections().map((x) => ({ id: x.id })) : sections
  const examSubjects = fromApi && !demo ? getSchoolSubjects() : examSubjectsOfDemo()
  const [creating, setCreating] = useState(false)
  const [createKey, setCreateKey] = useState(newIdempotencyKey)
  const [name, setName] = useState('')
  const [term, setTerm] = useState<string>(DEFAULT_TERM.name)
  const [sectionIds, setSectionIds] = useState<string[]>(sectionOptions.map((s) => s.id))
  const [rows, setRows] = useState<Record<string, PaperRow>>(() => blankRows(examSubjects))
  const [typed, setTyped] = useState<TypedRow[]>([])
  const nextKey = useRef(1)
  const focusKey = useRef<number | null>(null)
  const [from, setFrom] = useState(nextSchoolDay(DEFAULT_TERM.start))
  const [send, setSend] = useState(true)
  const [tried, setTried] = useState(false)

  useEffect(() => {
    if (!open) return
    setCreateKey(newIdempotencyKey())
    setName('')
    setTerm(DEFAULT_TERM.name)
    setSectionIds(sectionOptions.map((s) => s.id))
    setRows(blankRows(examSubjects))
    setTyped([])
    setFrom(nextSchoolDay(DEFAULT_TERM.start))
    setSend(true)
    setTried(false)
    // Only on opening (the lists are rebuilt on every render).
  }, [open])

  const setRow = (id: string, patch: Partial<PaperRow>) => setRows((r) => ({ ...r, [id]: { ...(r[id] ?? NO_ROW), ...patch } }))
  const rowOf = (id: string): PaperRow => rows[id] ?? NO_ROW
  const chosen = examSubjects.filter((s) => rowOf(s.id).on)
  const setTypedRow = (key: number, patch: Partial<TypedRow>) => setTyped((list) => list.map((t) => (t.key === key ? { ...t, ...patch } : t)))
  /** The listed subject a typed name is (ignoring case), if any: it is sent as that subject. */
  const listedNamed = (name: string) => examSubjects.find((s) => subjectNameKey(s.name) === subjectNameKey(name))

  /** Max marks and date: the same rules for a listed and a typed subject. */
  function paperError(r: { max: string; date: string }) {
    const max = maxMarksProblem(r.max)
    if (max) return max
    if (!r.date) return 'Choose the date.'
    if (r.date < TODAY_ISO) return 'Choose a date from today.'
    const closed = closedReason(r.date)
    if (closed) return `School is closed on ${formatDate(parseISODate(r.date))} (${closed}).`
    return ''
  }
  function rowError(id: string) {
    const r = rowOf(id)
    return r.on ? paperError(r) : ''
  }
  function typedError(t: TypedRow) {
    const name = subjectNameProblem(t.name)
    if (name) return name
    const listed = listedNamed(t.name)
    if (listed && rowOf(listed.id).on) return `${listed.name} is already in this exam.`
    if (typed.some((o) => o.key < t.key && subjectNameKey(o.name) === subjectNameKey(t.name))) return 'This subject is added twice.'
    return paperError(t)
  }

  function addTypedRow() {
    const key = nextKey.current++
    focusKey.current = key
    setTyped((list) => [...list, { key, name: '', max: '100', date: '' }])
  }

  const duplicate = getAllExams().some((e) => e.name.trim().toLowerCase() === name.trim().toLowerCase())
  const errors = {
    name: !name.trim() ? 'Enter the exam name.' : duplicate ? 'An exam with this name already exists.' : '',
    classes: sectionIds.length ? '' : 'Choose at least one class.',
    subjects: chosen.length + typed.length ? '' : 'Choose at least one subject.',
    rows: chosen.some((s) => rowError(s.id)) || typed.some((t) => typedError(t)) ? 'Fix the subjects marked in red above.' : '',
  }
  const e = (k: keyof typeof errors) => (tried ? errors[k] : '')

  function pickTerm(v: string) {
    setTerm(v)
    const t = TERMS.find((x) => x.name === v)
    if (t) setFrom(nextSchoolDay(t.start < TODAY_ISO ? TODAY_ISO : t.start))
  }

  /** One paper a school day, in the order listed, from the chosen date. */
  function fillDates() {
    if (!from) return
    let d = nextSchoolDay(from)
    const next = { ...rows }
    for (const s of chosen) {
      next[s.id] = { ...next[s.id], date: d }
      d = nextSchoolDay(addDaysISO(d, 1))
    }
    const nextTyped = typed.map((t) => {
      const row = { ...t, date: d }
      d = nextSchoolDay(addDaysISO(d, 1))
      return row
    })
    setRows(next)
    setTyped(nextTyped)
    toast.info(`Dates filled for ${chosen.length + typed.length} papers`, { description: 'One paper a school day, skipping Sundays and holidays' })
  }

  async function create() {
    setTried(true)
    if (creating || Object.values(errors).some(Boolean)) return
    // A typed name that is one of the listed subjects goes as that subject; any other by name (the server makes it).
    const papers: (CreateExamSubject & { label: string })[] = [
      ...chosen.map((s) => ({ subjectId: s.id, maxMarks: Number(rowOf(s.id).max.trim()), date: rowOf(s.id).date, label: s.name })),
      ...typed.map((t) => {
        const listed = listedNamed(t.name)
        const name = cleanSubjectName(t.name)
        const paper = { maxMarks: Number(t.max.trim()), date: t.date }
        return listed ? { ...paper, subjectId: listed.id, label: listed.name } : { ...paper, subjectName: name, label: name }
      }),
    ].sort((a, b) => a.date.localeCompare(b.date))
    const ordered = sectionOptions.map((s) => s.id).filter((id) => sectionIds.includes(id))
    setCreating(true)
    let exam
    try {
      exam = await addExam({ name: name.trim(), term, sectionIds: ordered, subjects: papers.map(({ label: _label, ...p }) => p) }, { idempotencyKey: createKey })
    } catch (error) {
      toast.error("The exam wasn't created", { description: actionErrorMessage(error) })
      setCreating(false)
      return
    }
    let sent = send
    if (send) {
      const lines = papers.map((p) => `${formatDate(parseISODate(p.date))} · ${p.label} (${p.maxMarks} marks)`).join('\n')
      for (const id of ordered) {
        const notice = {
          title: `${exam.name}: exam timetable`,
          body: `Dear parents, here is the ${exam.name} timetable for Class ${sectionLabel(id)}:\n${lines}\nPapers start at ${formatTime(EXAM_START)}.`,
          audience: `Class ${sectionLabel(id)} parents`,
          channels: ['push', 'whatsapp'] as ('push' | 'whatsapp')[],
          sentBy: 'Exam cell',
        }
        if (!fromApi) {
          addAnnouncement(notice)
          continue
        }
        // A real session: a circular to the class's parents through the API (Prompt 22), which works out its own reach.
        const [className = '', ...rest] = sectionLabel(id).split('-')
        try {
          await sendCircular({
            ...notice,
            audienceSpec: { kind: 'section', className, sectionName: rest.join('-') },
            reach: { recipients: 0, whatsapp: 0, sms: 0 },
          })
        } catch (error) {
          sent = false
          toast.error(`The ${sectionLabel(id)} timetable circular wasn't sent`, { description: actionErrorMessage(error) })
        }
      }
    }
    setCreating(false)
    onOpenChange(false)
    toast.success('Exam created', { description: sent ? `${exam.name} · timetable sent to parents of ${sectionsText(ordered)}` : `${exam.name} · ${papers.length} papers` })
    onCreated(exam.id)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="Create exam"
      description="Teachers enter marks once you open marks entry."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={create} disabled={creating}>
            Create exam
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4">
          <Field label="Exam name" htmlFor="exam-name" error={e('name')}>
            <Input id="exam-name" value={name} onChange={(ev) => setName(ev.target.value)} placeholder="e.g. Unit Test 2" />
          </Field>
          <Field label="Term" htmlFor="exam-term">
            <Select value={term} onValueChange={pickTerm}>
              <SelectTrigger id="exam-term" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TERMS.map((t) => (
                  <SelectItem key={t.name} value={t.name}>
                    {t.name} · {t.months}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink2">Classes</legend>
          <div className="grid grid-cols-4 gap-2">
            {sectionOptions.map((s) => {
              const id = `exam-class-${s.id}`
              const checked = sectionIds.includes(s.id)
              return (
                <label key={s.id} htmlFor={id} className={cn('flex cursor-pointer items-center gap-2.5 rounded-control px-3 py-2.5 ring-1 ring-inset', checked ? 'bg-role-tint ring-role/40' : 'bg-paper ring-line')}>
                  <Checkbox id={id} checked={checked} onCheckedChange={(v) => setSectionIds((ids) => (v === true ? [...ids, s.id] : ids.filter((x) => x !== s.id)))} />
                  <span className="text-sm leading-tight">
                    <span className="block font-semibold text-ink">{sectionLabel(s.id)}</span>
                    <span className="block text-xs text-ink3">{getStudentsBySection(s.id).length} students</span>
                  </span>
                </label>
              )
            })}
          </div>
          {e('classes') && <p className="mt-1.5 text-xs font-medium text-bad">{e('classes')}</p>}
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink2">Subjects, max marks and dates</legend>
          <div className="mb-3 flex flex-wrap items-end gap-2 rounded-card bg-paper2 px-3 py-3">
            <Field label="First paper on" htmlFor="exam-from">
              <Input id="exam-from" type="date" className="w-[170px] bg-paper" min={TODAY_ISO} value={from} onChange={(ev) => setFrom(ev.target.value)} />
            </Field>
            <Button variant="outline" className="bg-paper" onClick={fillDates} disabled={!from || !(chosen.length + typed.length)}>
              <CalendarRange />
              Schedule one paper a day
            </Button>
          </div>
          <div className="overflow-hidden rounded-card ring-1 ring-line ring-inset">
            <table className="w-full text-sm">
              <caption className="sr-only">Subjects in this exam</caption>
              <thead className="bg-paper2">
                <tr className="text-left text-xs text-ink2">
                  <th scope="col" className="px-3 py-2 font-bold">
                    Subject
                  </th>
                  <th scope="col" className="w-28 px-3 py-2 font-bold">
                    Max marks
                  </th>
                  <th scope="col" className="w-48 px-3 py-2 font-bold">
                    Date
                  </th>
                </tr>
              </thead>
              <tbody>
                {examSubjects.map((s) => {
                  const r = rowOf(s.id)
                  const err = tried ? rowError(s.id) : ''
                  return (
                    <tr key={s.id} className="border-t border-line align-top">
                      <td className="px-3 py-2">
                        <label className="flex h-9 cursor-pointer items-center gap-2.5">
                          <Checkbox checked={r.on} onCheckedChange={(v) => setRow(s.id, { on: v === true })} aria-label={`Include ${s.name}`} />
                          <span className={cn('font-semibold', r.on ? 'text-ink' : 'text-ink3')}>{s.name}</span>
                        </label>
                        {err && <p className="mt-0.5 pl-7 text-xs font-medium text-bad">{err}</p>}
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          inputMode="numeric"
                          maxLength={4}
                          aria-label={`Max marks for ${s.name}`}
                          className="h-9 w-20 text-right tabular-nums"
                          disabled={!r.on}
                          value={r.max}
                          onChange={(ev) => setRow(s.id, { max: ev.target.value.replace(/\D/g, '') })}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input type="date" aria-label={`Date for ${s.name}`} className="h-9 w-[170px]" disabled={!r.on} min={TODAY_ISO} value={r.date} onChange={(ev) => setRow(s.id, { date: ev.target.value })} />
                      </td>
                    </tr>
                  )
                })}
                {typed.map((t, i) => {
                  const err = tried ? typedError(t) : ''
                  const label = cleanSubjectName(t.name) || `added subject ${i + 1}`
                  return (
                    <tr key={t.key} className="border-t border-line bg-aca-tint/40 align-top">
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5">
                          <Input
                            ref={(el) => {
                              if (el && focusKey.current === t.key) {
                                focusKey.current = null
                                el.focus()
                              }
                            }}
                            aria-label={`Subject name ${i + 1}`}
                            placeholder="e.g. Computer Science"
                            maxLength={MAX_SUBJECT_NAME}
                            className="h-9 bg-paper"
                            value={t.name}
                            onChange={(ev) => setTypedRow(t.key, { name: ev.target.value })}
                          />
                          <Button variant="ghost" size="icon-sm" aria-label={`Remove ${label}`} onClick={() => setTyped((list) => list.filter((x) => x.key !== t.key))}>
                            <X />
                          </Button>
                        </div>
                        {err && <p className="mt-0.5 text-xs font-medium text-bad">{err}</p>}
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          inputMode="numeric"
                          maxLength={4}
                          aria-label={`Max marks for ${label}`}
                          className="h-9 w-20 bg-paper text-right tabular-nums"
                          value={t.max}
                          onChange={(ev) => setTypedRow(t.key, { max: ev.target.value.replace(/\D/g, '') })}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input type="date" aria-label={`Date for ${label}`} className="h-9 w-[170px] bg-paper" min={TODAY_ISO} value={t.date} onChange={(ev) => setTypedRow(t.key, { date: ev.target.value })} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2">
              <Button variant="outline" size="sm" onClick={addTypedRow} disabled={typed.length + chosen.length >= MAX_EXAM_SUBJECTS}>
                <Plus />
                Add subject
              </Button>
              <span className="text-xs text-ink3">Not in the list? Type its name, max marks (1 to {MAX_PAPER_MARKS}) and date. It's added to the school's subjects.</span>
            </div>
          </div>
          {(e('subjects') || e('rows')) && <p className="mt-1.5 text-xs font-medium text-bad">{e('subjects') || e('rows')}</p>}
        </fieldset>

        <label htmlFor="exam-send" className="flex cursor-pointer items-start gap-3 rounded-card bg-paper2 px-4 py-3.5">
          <Checkbox id="exam-send" checked={send} onCheckedChange={(v) => setSend(v === true)} className="mt-0.5" />
          <span>
            <span className="block text-sm font-semibold text-ink">Send exam timetable to parents</span>
            <span className="block text-sm text-ink3">
              A circular to the parents of {sectionIds.length ? sectionsText(sectionOptions.map((s) => s.id).filter((id) => sectionIds.includes(id))) : 'the chosen classes'} in the app and on WhatsApp.
            </span>
          </span>
        </label>
      </div>
    </SidePanel>
  )
}
