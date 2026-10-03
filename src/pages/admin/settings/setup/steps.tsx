import { useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, FileSpreadsheet, Plus, Trash2, Upload, X } from 'lucide-react'
import { formatDate, formatDayMonth, formatINR, formatNumber, parseISODate } from '@/lib/format'
import { CBSE_PRESETS, feeStructures, getAllStaff, getMissingApaarStudents, LANGUAGE_OPTIONS, school, schoolSections, schoolStats, TODAY_ISO, type SetupTerm } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SCHOOL_LANGUAGE_LABEL, SETUP_STEPS } from '@shared/onboarding'
import { ApiError } from '@/lib/api'
import { setupApi, type ServerSetup } from '@/lib/setupApi'
import { DEFAULT_SETUP_DRAFT } from '@/mock/data/settings'
import { SchoolProfileForm } from '../ProfileSection'
import { Field, Panel } from '../shared'
import { ServerImportDialog } from '../../imports/ServerImportDialog'
import { useCan } from '@/lib/permissions'

export const SETUP_STEP_LABELS = [
  'School profile',
  'Academic year and terms',
  'Classes, sections and subjects',
  'Import staff',
  'Import students',
  'Fee structure',
  'Messages and languages',
]

/** A signed-in session's setup on the API (Prompt 8); undefined for the dev switcher (the mock store). */
export type ServerSetupReady = Extract<ServerSetup, { status: 'ready' }>

interface StepProps {
  /** Marks the step done (and, signed in, saves `data` to the API first) and moves on. */
  complete: (detail?: string, data?: Record<string, unknown>) => void
  back?: ReactNode
  server?: ServerSetupReady
}

/**
 * One wizard step. Finishing it marks it done and moves on: in the store (setupStepsDone) for the dev switcher, or
 * saved to the API for a signed-in session, so the wizard opens at the school's real progress after a reload.
 */
export function StepBody({ step, onNext, onBack, server }: { step: number; onNext: () => void; onBack?: () => void; server?: ServerSetupReady }) {
  const completeStep = useDataStore((s) => s.completeSetupStep)
  const [saving, setSaving] = useState(false)
  const complete = (detail?: string, data: Record<string, unknown> = {}) => {
    if (!server) {
      completeStep(step, SETUP_STEP_LABELS[step - 1], detail)
      onNext()
      return
    }
    if (saving) return
    setSaving(true)
    server
      .complete(SETUP_STEPS[step - 1]!, data)
      .then(() => {
        toast.success('Step saved', { description: SETUP_STEP_LABELS[step - 1] })
        onNext()
      })
      .catch((e: unknown) => toast.error('Step not saved', { description: e instanceof ApiError ? e.message : 'Try again.' }))
      .finally(() => setSaving(false))
  }
  const back = onBack && (
    <Button type="button" variant="outline" onClick={onBack}>
      Back
    </Button>
  )
  switch (step) {
    case 1:
      return <SchoolProfileForm submitLabel="Save and continue" onSaved={() => complete()} leading={back} />
    case 2:
      return <YearStep complete={complete} back={back} server={server} />
    case 3:
      return server ? <ServerClassesStep complete={complete} back={back} server={server} /> : <ClassesStep complete={complete} back={back} />
    case 4:
      return server ? <ServerImportStep kind="staff" complete={complete} back={back} server={server} /> : <ImportStep kind="staff" complete={complete} back={back} />
    case 5:
      return server ? <ServerImportStep kind="students" complete={complete} back={back} server={server} /> : <ImportStep kind="students" complete={complete} back={back} />
    case 6:
      return <FeeStep complete={complete} back={back} server={server} />
    default:
      return <MessagesStep complete={complete} back={back} server={server} />
  }
}

function Footer({ back, note, children }: { back?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-4 flex items-center justify-end gap-2">
      {note && <div className="mr-auto text-sm text-bad">{note}</div>}
      {back}
      {children}
    </div>
  )
}

// ── 2 Academic year and terms ──
function YearStep({ complete, back, server }: StepProps) {
  const storeDraft = useDataStore((s) => s.setupDraft)
  const year = useDataStore((s) => s.schoolProfile.academicYear)
  const update = useDataStore((s) => s.updateSetupDraft)
  // Signed in: what the school saved before, else the April–March year with two halves.
  const saved = server?.progress.steps.year?.data as { yearStart?: string; yearEnd?: string; terms?: SetupTerm[] } | undefined
  const draft = server ? { yearStart: saved?.yearStart ?? DEFAULT_SETUP_DRAFT.yearStart, yearEnd: saved?.yearEnd ?? DEFAULT_SETUP_DRAFT.yearEnd, terms: saved?.terms ?? DEFAULT_SETUP_DRAFT.terms } : storeDraft
  const [start, setStart] = useState(draft.yearStart)
  const [end, setEnd] = useState(draft.yearEnd)
  const [terms, setTerms] = useState<SetupTerm[]>(draft.terms)
  const [touched, setTouched] = useState(false)

  const errors: string[] = []
  if (!start || !end || start >= end) errors.push('The year has to end after it starts.')
  if (!terms.length) errors.push('Add at least one term.')
  terms.forEach((t, i) => {
    if (!t.name.trim()) errors.push(`Term ${i + 1} needs a name.`)
    else if (!t.from || !t.to || t.from > t.to) errors.push(`${t.name} has to end after it starts.`)
    else if (t.from < start || t.to > end) errors.push(`${t.name} falls outside the academic year.`)
    else if (i > 0 && t.from <= terms[i - 1].to) errors.push(`${t.name} overlaps ${terms[i - 1].name}.`)
  })
  const setTerm = (i: number, patch: Partial<SetupTerm>) => setTerms((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)))

  return (
    <>
      <Panel title={`Academic year ${year}`} description="The school year and its terms. Fee instalments are set separately, in Fees.">
        <div className="grid max-w-md grid-cols-2 gap-4">
          <Field id="yr-start" label="Starts on">
            <Input id="yr-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field id="yr-end" label="Ends on">
            <Input id="yr-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <table className="mt-5 w-full max-w-2xl text-sm">
          <thead>
            <tr className="text-left text-xs text-ink3">
              <th className="pb-1.5 font-semibold">Term</th>
              <th className="pb-1.5 font-semibold">From</th>
              <th className="pb-1.5 font-semibold">To</th>
              <th className="sr-only">Remove</th>
            </tr>
          </thead>
          <tbody>
            {terms.map((t, i) => (
              <tr key={i}>
                <td className="py-1 pr-2">
                  <Input value={t.name} aria-label={`Term ${i + 1} name`} onChange={(e) => setTerm(i, { name: e.target.value.slice(0, 30) })} />
                </td>
                <td className="py-1 pr-2">
                  <Input type="date" value={t.from} aria-label={`${t.name} starts`} onChange={(e) => setTerm(i, { from: e.target.value })} />
                </td>
                <td className="py-1 pr-2">
                  <Input type="date" value={t.to} aria-label={`${t.name} ends`} onChange={(e) => setTerm(i, { to: e.target.value })} />
                </td>
                <td className="py-1">
                  <Button variant="ghost" size="icon" aria-label={`Remove ${t.name}`} onClick={() => setTerms((ts) => ts.filter((_, j) => j !== i))}>
                    <Trash2 />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Button variant="outline" size="sm" className="mt-2" disabled={terms.length >= 4} onClick={() => setTerms((ts) => [...ts, { name: `Term ${ts.length + 1}`, from: '', to: '' }])}>
          <Plus />
          Add term
        </Button>
      </Panel>
      <Footer back={back} note={touched && errors.length ? errors[0] : undefined}>
        <Button
          onClick={() => {
            setTouched(true)
            if (errors.length) return
            if (!server) update({ yearStart: start, yearEnd: end, terms })
            complete(`${terms.length} terms`, { yearStart: start, yearEnd: end, terms })
          }}
        >
          Save and continue
        </Button>
      </Footer>
    </>
  )
}

// ── 3 Classes, sections and subjects ──
function ClassesStep({ complete, back }: StepProps) {
  const draft = useDataStore((s) => s.setupDraft)
  const update = useDataStore((s) => s.updateSetupDraft)
  const [subjects, setSubjects] = useState(draft.classSubjects)
  const [touched, setTouched] = useState(false)
  const classes = [...new Set(schoolSections.map((s) => s.className))].sort((a, b) => Number(a) - Number(b))
  const missing = classes.filter((c) => !subjects[c]?.length)

  return (
    <>
      <Panel title="Quick add from CBSE presets" description="Fills in the usual CBSE subjects for a stage. You can remove any you don't teach.">
        <div className="flex flex-wrap gap-2">
          {CBSE_PRESETS.map((p) => (
            <Button
              key={p.id}
              variant="outline"
              size="sm"
              onClick={() => {
                setSubjects((s) => ({ ...s, ...Object.fromEntries(p.classes.map((c) => [c, [...p.subjects]])) }))
                toast.success('CBSE preset applied', { description: `${p.label}: ${p.subjects.length} subjects` })
              }}
            >
              <Plus />
              {p.label}
            </Button>
          ))}
        </div>
      </Panel>
      <Panel className="mt-4" title={`${classes.length} classes · ${schoolSections.length} sections · ${formatNumber(schoolStats.students)} students`}>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-ink3">
              <th className="py-1.5 font-semibold">Class</th>
              <th className="py-1.5 font-semibold">Sections</th>
              <th className="py-1.5 font-semibold">Subjects</th>
            </tr>
          </thead>
          <tbody>
            {classes.map((c) => {
              const secs = schoolSections.filter((s) => s.className === c)
              const list = subjects[c] ?? []
              return (
                <tr key={c} className="border-b border-line align-top last:border-0">
                  <td className="py-2 pr-3 font-semibold whitespace-nowrap text-ink">Class {c}</td>
                  <td className="py-2 pr-3 whitespace-nowrap text-ink2">{secs.map((s) => s.sectionName).join(', ')}</td>
                  <td className="py-2">
                    {list.length ? (
                      <ul className="flex flex-wrap gap-1.5">
                        {list.map((subj) => (
                          <li key={subj} className="flex items-center gap-1 rounded-full bg-paper2 py-0.5 pr-1 pl-2.5 text-xs text-ink ring-1 ring-line">
                            {subj}
                            <button
                              type="button"
                              aria-label={`Remove ${subj} from Class ${c}`}
                              className="flex size-4 cursor-pointer items-center justify-center rounded-full text-ink3 hover:bg-line hover:text-ink"
                              onClick={() => setSubjects((s) => ({ ...s, [c]: list.filter((x) => x !== subj) }))}
                            >
                              <X className="size-3" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-xs font-semibold text-bad">No subjects yet: apply a preset</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </Panel>
      <Footer back={back} note={touched && missing.length ? `Add subjects for Class ${missing.join(', ')}.` : undefined}>
        <Button
          onClick={() => {
            setTouched(true)
            if (missing.length) return
            update({ classSubjects: subjects })
            complete(`${classes.length} classes, ${schoolSections.length} sections`)
          }}
        >
          Save and continue
        </Button>
      </Footer>
    </>
  )
}

// ── 4 and 5 Imports ──
function ImportStep({ kind, complete, back }: StepProps & { kind: 'staff' | 'students' }) {
  const navigate = useNavigate()
  const draft = useDataStore((s) => s.setupDraft)
  const update = useDataStore((s) => s.updateSetupDraft)
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileError, setFileError] = useState('')
  const imp = kind === 'staff' ? draft.staffImport : draft.studentImport
  const now = kind === 'staff' ? getAllStaff().length : schoolStats.students
  const apaar = kind === 'students' ? getMissingApaarStudents().length : 0

  function checkFile(file?: File) {
    if (!file) return
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) return setFileError(`${file.name} isn't an Excel or CSV file. Choose a .xlsx, .xls or .csv file.`)
    setFileError('')
    update({ [kind === 'staff' ? 'staffImport' : 'studentImport']: { file: file.name, rows: now, on: TODAY_ISO } })
    toast.success('File checked', { description: `${file.name} · matches the ${kind} list, nothing new to add` })
  }

  return (
    <>
      <Panel title={kind === 'staff' ? 'Staff records' : 'Student records'} description={kind === 'staff' ? 'Names, roles, subjects, joining dates and salary structures.' : 'Students, parents, classes, admission numbers and APAAR IDs.'}>
        <div className="flex items-center gap-3 rounded-control border border-line bg-paper2 p-3">
          <FileSpreadsheet className="size-8 shrink-0 text-fin" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">{imp.file}</p>
            <p className="text-xs text-ink2">
              {formatNumber(imp.rows)} rows · imported {formatDate(parseISODate(imp.on), { year: true })}
            </p>
          </div>
          <StatusPill variant="good" size="sm">
            Imported
          </StatusPill>
        </div>
        <p className="mt-3 text-sm text-ink2">
          {kind === 'staff'
            ? `${now} people are on the staff list now. Their logins are in Settings → Users.`
            : `${formatNumber(now)} students in ${schoolSections.length} sections.`}
          {apaar > 0 && ` ${apaar} still need an APAAR ID; you can add them after going live.`}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="sr-only"
            aria-label={`Upload an updated ${kind} file`}
            aria-invalid={Boolean(fileError) || undefined}
            aria-describedby={fileError ? `import-${kind}-error` : undefined}
            onChange={(e) => {
              checkFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
            <Upload />
            Upload an updated file
          </Button>
          <Button variant="outline" size="sm" onClick={() => navigate(kind === 'staff' ? '/admin/staff' : '/admin/students')}>
            Open the {kind === 'staff' ? 'staff' : 'student'} list
            <ArrowRight />
          </Button>
        </div>
        {fileError && (
          <p id={`import-${kind}-error`} className="mt-2 text-xs font-medium text-bad">
            {fileError}
          </p>
        )}
      </Panel>
      <Footer back={back}>
        <Button onClick={() => complete(`${formatNumber(now)} ${kind}`)}>Continue</Button>
      </Footer>
    </>
  )
}

// ── 6 Fee structure ──
function FeeStep({ complete, back, server }: StepProps) {
  const navigate = useNavigate()
  const feesOn = useSession((s) => s.activeModules.fin !== false)
  const feeSetup = useDataStore((s) => s.feeSetup)
  const update = useDataStore((s) => s.updateSetupDraft)

  if (!feesOn) {
    return (
      <>
        <Panel title="The Fees module is switched off" description="This step is only needed when the school collects fees in School OS. Skip it now; switch Fees on in Settings → Modules later if you need it.">
          <Button variant="outline" onClick={() => navigate('/admin/settings?section=modules')}>
            Open Settings → Modules
            <ArrowRight />
          </Button>
        </Panel>
        <Footer back={back}>
          <Button
            onClick={() => {
              if (!server) update({ feeSkipped: true })
              complete('Skipped (Fees is off)', { skipped: true })
            }}
          >
            Skip this step
          </Button>
        </Footer>
      </>
    )
  }

  if (server) {
    return (
      <>
        <Panel title={`Fee structure, ${school.academicYear}`} description="Fee heads, instalments and route fees are set up in Fees → Fee structure. You can do that after setup; collections start once it is in place.">
          <Button variant="outline" size="sm" onClick={() => navigate('/admin/fees?tab=structure')}>
            Open Fees → Fee structure
            <ArrowRight />
          </Button>
        </Panel>
        <Footer back={back}>
          <Button onClick={() => complete('Set up in Fees', { skipped: true })}>Continue</Button>
        </Footer>
      </>
    )
  }

  const rows = [...feeSetup].sort((a, b) => Number(a.className) - Number(b.className))
  return (
    <>
      <Panel
        title={`Fee structure, ${school.academicYear}`}
        description={`Annual fees per class, paid in ${feeStructures[0].instalments.length} instalments (${feeStructures[0].instalments.map((i) => formatDayMonth(parseISODate(i.dueDate))).join(', ')}). Transport is charged only to bus users.`}
      >
        <table className="w-full max-w-2xl text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-ink3">
              <th className="py-1.5 font-semibold">Class</th>
              <th className="py-1.5 font-semibold">Heads</th>
              <th className="py-1.5 text-right font-semibold">Annual fee</th>
              <th className="py-1.5 text-right font-semibold">Transport</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => {
              const school = f.heads.filter((h) => !h.busOnly)
              const bus = f.heads.filter((h) => h.busOnly).reduce((s, h) => s + h.amount, 0)
              return (
                <tr key={f.className} className="border-b border-line last:border-0">
                  <td className="py-1.5 font-semibold text-ink">Class {f.className}</td>
                  <td className="py-1.5 text-ink2">{school.map((h) => h.name).join(', ')}</td>
                  <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{formatINR(school.reduce((s, h) => s + h.amount, 0))}</td>
                  <td className="py-1.5 text-right text-ink2 tabular-nums">{bus ? formatINR(bus) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => navigate('/admin/fees?tab=structure')}>
          Edit in Fees → Fee structure
          <ArrowRight />
        </Button>
      </Panel>
      <Footer back={back}>
        <Button
          onClick={() => {
            update({ feeSkipped: false })
            complete(`Classes 1–10`)
          }}
        >
          Confirm fee structure
        </Button>
      </Footer>
    </>
  )
}

// ── 7 Messages and languages ──
const CHANNELS = [
  { id: 'app', label: 'Parent app', note: 'Always on: notices, homework, fees and messages.', locked: true },
  { id: 'sms', label: 'SMS', note: 'For parents without the app. Uses the DLT-registered templates.' },
  { id: 'whatsapp', label: 'WhatsApp', note: 'Through the WhatsApp Business API.' },
]

function MessagesStep({ complete, back, server }: StepProps) {
  const navigate = useNavigate()
  const storeDraft = useDataStore((s) => s.setupDraft)
  const storeLanguages = useDataStore((s) => s.schoolProfile.languages)
  const update = useDataStore((s) => s.updateSetupDraft)
  const updateProfile = useDataStore((s) => s.updateSchoolProfile)
  // Signed in: what the school saved before; paid channels only where the School OS team switched them on.
  const saved = server?.progress.steps.messages?.data as { channels?: string[]; languages?: string[]; parentLanguage?: string } | undefined
  const enabled = (id: string) => !server || id === 'app' || (server.progress.structure.channels as string[]).includes(id)
  const draft = server ? { channels: (saved?.channels ?? ['app']).filter(enabled), parentLanguage: saved?.parentLanguage ?? 'English' } : storeDraft
  const profileLanguages = server ? (saved?.languages ?? server.progress.structure.languages.map((l) => SCHOOL_LANGUAGE_LABEL[l])) : storeLanguages
  const [channels, setChannels] = useState(draft.channels.includes('app') ? draft.channels : ['app', ...draft.channels])
  const [languages, setLanguages] = useState(profileLanguages)
  const [parentLanguage, setParentLanguage] = useState(draft.parentLanguage)
  const [touched, setTouched] = useState(false)
  // Signed in, messages go out only in the languages the School OS team switched on.
  const appLanguage = (l: string) => !server || server.progress.structure.languages.some((k) => SCHOOL_LANGUAGE_LABEL[k] === l)
  const error = !languages.length ? 'Choose at least one language.' : !languages.includes(parentLanguage) ? "Choose the parents' language from the languages offered." : !appLanguage(parentLanguage) ? "Messages can't go out in that language for this school yet." : ''

  return (
    <>
      <div className="grid grid-cols-2 items-start gap-4">
        <Panel title="How parents hear from the school">
          <ul className="flex flex-col gap-3">
            {CHANNELS.map((c) => (
              <li key={c.id}>
                <label className="flex cursor-pointer items-start gap-3">
                  <Checkbox
                    className="mt-0.5"
                    checked={channels.includes(c.id)}
                    disabled={c.locked || !enabled(c.id)}
                    onCheckedChange={(v) => setChannels((x) => (v === true ? [...x, c.id] : x.filter((y) => y !== c.id)))}
                  />
                  <span>
                    <span className="block text-sm font-semibold text-ink">{c.label}</span>
                    <span className="block text-xs text-ink2">{enabled(c.id) ? c.note : 'Not switched on for the school yet. Ask the School OS team.'}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/admin/communication?tab=templates')}>
            Review message templates
            <ArrowRight />
          </Button>
        </Panel>
        <Panel title="Languages">
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-ink2">Languages offered</legend>
            <div className="flex flex-wrap gap-2">
              {LANGUAGE_OPTIONS.map((l) => (
                <label key={l} className="flex cursor-pointer items-center gap-2 rounded-control border border-line bg-paper px-3 py-2 text-sm text-ink has-[:checked]:border-role has-[:checked]:bg-role-tint">
                  <Checkbox checked={languages.includes(l)} onCheckedChange={(v) => setLanguages((x) => (v === true ? [...x, l] : x.filter((y) => y !== l)))} />
                  {l}
                </label>
              ))}
            </div>
          </fieldset>
          <Field id="msg-lang" label="Parents' message language" className="mt-4 max-w-xs">
            <Select value={parentLanguage} onValueChange={setParentLanguage}>
              <SelectTrigger id="msg-lang" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(server ? languages.filter(appLanguage) : languages.length ? languages : LANGUAGE_OPTIONS).map((l) => (
                  <SelectItem key={l} value={l}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </Panel>
      </div>
      <Footer back={back} note={touched && error ? error : undefined}>
        <Button
          onClick={() => {
            setTouched(true)
            if (error) return
            const detail = `${channels.length} channels · ${languages.length} languages`
            if (server) {
              // The languages offered are the profile's: save them there too, then the step.
              setupApi
                .saveProfile({ languages })
                .then(() => {
                  updateProfile({ languages })
                  complete(detail, { channels, languages, parentLanguage })
                })
                .catch((e: unknown) => toast.error('Step not saved', { description: e instanceof ApiError ? e.message : 'Try again.' }))
              return
            }
            if (JSON.stringify(languages) !== JSON.stringify(profileLanguages)) updateProfile({ languages })
            update({ channels, parentLanguage })
            complete(detail)
          }}
        >
          Save and continue
        </Button>
      </Footer>
    </>
  )
}

// ── Signed in (Prompt 8): steps 3–5 on the school's real data ──

/** Classes and sections as onboarding seeded them; subjects per class are saved with the step. */
function ServerClassesStep({ complete, back, server }: StepProps & { server: ServerSetupReady }) {
  const { classes, subjects: all } = server.progress.structure
  const saved = (server.progress.steps.classes?.data as { classSubjects?: Record<string, string[]> } | undefined)?.classSubjects
  const [subjects, setSubjects] = useState<Record<string, string[]>>(saved ?? {})
  const [touched, setTouched] = useState(false)
  const missing = classes.filter((c) => !subjects[c.name]?.length).map((c) => c.name)
  const sections = classes.reduce((n, c) => n + c.sections.length, 0)

  return (
    <>
      <Panel title="Quick add the school's subjects" description={`Adds the ${all.length} subjects the school was set up with to every class. Remove any a class doesn't take.`}>
        <Button
          variant="outline"
          size="sm"
          disabled={!all.length}
          onClick={() => {
            setSubjects(Object.fromEntries(classes.map((c) => [c.name, [...all]])))
            toast.success('Subjects added', { description: `${all.length} subjects in ${classes.length} classes` })
          }}
        >
          <Plus />
          Add to every class
        </Button>
      </Panel>
      <Panel className="mt-4" title={`${classes.length} classes · ${sections} sections`}>
        {classes.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink3">
                <th className="py-1.5 font-semibold">Class</th>
                <th className="py-1.5 font-semibold">Sections</th>
                <th className="py-1.5 font-semibold">Subjects</th>
              </tr>
            </thead>
            <tbody>
              {classes.map((c) => {
                const list = subjects[c.name] ?? []
                return (
                  <tr key={c.name} className="border-b border-line align-top last:border-0">
                    <td className="py-2 pr-3 font-semibold whitespace-nowrap text-ink">Class {c.name}</td>
                    <td className="py-2 pr-3 whitespace-nowrap text-ink2">{c.sections.join(', ') || '—'}</td>
                    <td className="py-2">
                      {list.length ? (
                        <ul className="flex flex-wrap gap-1.5">
                          {list.map((subj) => (
                            <li key={subj} className="flex items-center gap-1 rounded-full bg-paper2 py-0.5 pr-1 pl-2.5 text-xs text-ink ring-1 ring-line">
                              {subj}
                              <button
                                type="button"
                                aria-label={`Remove ${subj} from Class ${c.name}`}
                                className="flex size-4 cursor-pointer items-center justify-center rounded-full text-ink3 hover:bg-line hover:text-ink"
                                onClick={() => setSubjects((s) => ({ ...s, [c.name]: list.filter((x) => x !== subj) }))}
                              >
                                <X className="size-3" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-xs font-semibold text-bad">No subjects yet: add them above</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-ink2">No classes yet. The School OS team sets them up during onboarding.</p>
        )}
      </Panel>
      <Footer back={back} note={touched && missing.length ? `Add subjects for Class ${missing.join(', ')}.` : undefined}>
        <Button
          onClick={() => {
            setTouched(true)
            if (missing.length) return
            complete(`${classes.length} classes, ${sections} sections`, { classSubjects: subjects })
          }}
        >
          Save and continue
        </Button>
      </Footer>
    </>
  )
}

/** Staff and students on the API: the counts as they are, and Import from Excel (the import tool, Prompt 10). */
function ServerImportStep({ kind, complete, back, server }: StepProps & { kind: 'staff' | 'students'; server: ServerSetupReady }) {
  const navigate = useNavigate()
  const [importOpen, setImportOpen] = useState(false)
  // What the API's import routes need (the principal opens the wizard but can't import by default).
  const canImport = useCan(kind === 'staff' ? 'hr.edit' : 'students.edit')
  const count = kind === 'staff' ? server.progress.structure.staff : server.progress.structure.students
  const noun = kind === 'staff' ? (count === 1 ? 'person' : 'people') : count === 1 ? 'student' : 'students'
  return (
    <>
      <Panel
        title={kind === 'staff' ? 'Staff records' : 'Student records'}
        description={kind === 'staff' ? 'Names, roles, subjects, joining dates and salary structures.' : 'Students, parents, classes, admission numbers and APAAR IDs.'}
      >
        <div className="flex items-center gap-3 rounded-control border border-line bg-paper2 p-3">
          <FileSpreadsheet className="size-8 shrink-0 text-fin" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">
              {formatNumber(count)} {noun} on School OS
            </p>
            <p className="text-xs text-ink2">{canImport ? 'Import a spreadsheet, or add people one by one from the list.' : 'Add people one by one from the list.'}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {canImport && (
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <Upload />
              Import from Excel
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => navigate(kind === 'staff' ? '/admin/staff' : '/admin/students')}>
            Open the {kind === 'staff' ? 'staff' : 'student'} list
            <ArrowRight />
          </Button>
        </div>
      </Panel>
      <Footer back={back}>
        <Button onClick={() => complete(`${formatNumber(count)} ${kind}`, { count })}>Continue</Button>
      </Footer>
      {canImport && (
        <ServerImportDialog
          kind={kind}
          open={importOpen}
          onOpenChange={setImportOpen}
          // The counts above, after an import or an undo (also one that finishes after the dialog closed).
          onChanged={server.reload}
        />
      )}
    </>
  )
}
