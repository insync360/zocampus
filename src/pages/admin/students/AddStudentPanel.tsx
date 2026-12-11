import { useEffect, useState } from 'react'
import { formatINR, formatDate, parseISODate } from '@/lib/format'
import { ADMISSION_CLASSES, feeStructures, getAllStudents, getScopedSectionIds, getSection, getStaff, routes, school, schoolSections, TODAY_ISO, type Gender, type Guardian, type LineItem, type Student } from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { newIdempotencyKey } from '@/lib/api'
import { actionErrorMessage, usePeopleActions } from '@/data/people/actions'
import { SidePanel, StepIndicator, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Field } from './studentsUi'

const STEPS = ['Student details', 'Guardians', 'Class & transport', 'Fees & concessions']
const HOUSES = ['Ganga', 'Yamuna', 'Kaveri', 'Godavari']
const LANGUAGES: { value: Guardian['language']; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'Hindi' },
  { value: 'kn', label: 'Kannada' },
  { value: 'te', label: 'Telugu' },
]

interface GuardianForm {
  name: string
  relation: Guardian['relation']
  phone: string
  email: string
  language: Guardian['language']
  hasWhatsApp: boolean
}
const blankGuardian = (relation: Guardian['relation']): GuardianForm => ({ name: '', relation, phone: '', email: '', language: 'en', hasWhatsApp: true })

interface Form {
  firstName: string
  lastName: string
  dob: string
  gender: Gender | ''
  house: string
  apaarId: string
  guardians: GuardianForm[]
  secondGuardian: boolean
  className: string
  sectionId: string
  routeId: string
  stopName: string
  sibling: boolean
  merit: boolean
  staffWard: boolean
  customName: string
  customAmount: string
}

const blankForm = (): Form => ({
  firstName: '',
  lastName: '',
  dob: '',
  gender: '',
  house: '',
  apaarId: '',
  guardians: [blankGuardian('father'), blankGuardian('mother')],
  secondGuardian: false,
  className: '',
  sectionId: '',
  routeId: 'none',
  stopName: '',
  sibling: false,
  merit: false,
  staffWard: false,
  customName: '',
  customAmount: '',
})

const digits = (s: string) => s.replace(/\D/g, '')
const ageOn = (dob: string, on: string) => {
  const a = parseISODate(dob)
  const b = parseISODate(on)
  return b.getFullYear() - a.getFullYear() - (b.getMonth() < a.getMonth() || (b.getMonth() === a.getMonth() && b.getDate() < a.getDate()) ? 1 : 0)
}

/** Add student: a wide SidePanel with four validated steps. The student joins the list at the top with a "New" pill. */
export function AddStudentPanel({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (open: boolean) => void; onAdded?: (s: Student) => void }) {
  useLiveData()
  const { addStudent } = usePeopleActions()
  const students = getAllStudents()
  // An API session offers the sections set up on ZoCampus (GET /v1/sections); the mock offers every section.
  const onSchoolOs = getScopedSectionIds()
  const [saving, setSaving] = useState(false)
  // One key per opening of the panel: retrying a submission whose answer was lost can't add the student twice.
  const [submissionKey, setSubmissionKey] = useState(newIdempotencyKey)
  const rules = useDataStore((s) => s.concessionRules)
  // The sibling rule is 10% of tuition up to its cap; the form offers the cap, as before.
  const siblingAmount = rules.find((r) => r.id === 'cr-sibling')?.cap ?? 0
  const meritAmount = rules.find((r) => r.id === 'cr-merit')?.value ?? 0
  const [step, setStep] = useState(0)
  const [shown, setShown] = useState<boolean[]>([false, false, false, false])
  const [form, setForm] = useState<Form>(blankForm)

  useEffect(() => {
    if (!open) return
    setStep(0)
    setShown([false, false, false, false])
    setForm(blankForm())
    setSubmissionKey(newIdempotencyKey())
  }, [open])

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }))
  const setGuardian = (i: number, patch: Partial<GuardianForm>) => setForm((f) => ({ ...f, guardians: f.guardians.map((g, j) => (j === i ? { ...g, ...patch } : g)) }))

  // ── Fees for the chosen class ──
  const structure = feeStructures.find((f) => f.className === form.className)
  const heads = structure?.heads.filter((h) => h.name !== 'Transport' || form.routeId !== 'none') ?? []
  const gross = heads.reduce((s, h) => s + h.amount, 0)
  const tuition = heads.find((h) => h.name === 'Tuition')?.amount ?? 0
  const concessions: LineItem[] = [
    ...(form.sibling ? [{ name: 'Sibling discount', amount: siblingAmount }] : []),
    ...(form.merit ? [{ name: 'Merit scholarship', amount: meritAmount }] : []),
    ...(form.staffWard ? [{ name: 'Staff ward (50% of tuition)', amount: Math.round(tuition / 2) }] : []),
    ...(form.customName.trim() && Number(form.customAmount) > 0 ? [{ name: form.customName.trim(), amount: Math.round(Number(form.customAmount)) }] : []),
  ]
  const net = gross - concessions.reduce((s, c) => s + c.amount, 0)
  const part = Math.round(net / 3 / 100) * 100

  // The demo's mock sections carry the class teacher's name; the API's carry the teacher's id.
  const sectionOptions = onSchoolOs
    ? onSchoolOs.flatMap((id) => {
        const s = schoolSections.find((x) => x.id === id) ?? getSection(id)
        return s ? [{ id, className: s.className, sectionName: s.sectionName, classTeacher: 'classTeacher' in s ? s.classTeacher : (getStaff(s.classTeacherId)?.name ?? '') }] : []
      })
    : schoolSections
  const sectionsOfClass = sectionOptions.filter((s) => s.className === form.className)
  const route = routes.find((r) => r.id === form.routeId)
  const nextRoll = 1 + students.filter((s) => s.sectionId === form.sectionId).reduce((m, s) => Math.max(m, s.rollNo), 0)

  // ── Validation per step ──
  const guardianErrors = (g: GuardianForm) => ({
    name: g.name.trim() ? '' : "Enter the guardian's name.",
    phone: digits(g.phone).length === 10 ? '' : 'Enter a 10-digit mobile number.',
    email: !g.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(g.email.trim()) ? '' : 'Enter a valid email or leave it blank.',
  })
  const errors = [
    {
      firstName: form.firstName.trim() ? '' : 'Enter the first name.',
      lastName: form.lastName.trim() ? '' : 'Enter the last name.',
      dob: !form.dob ? 'Enter the date of birth.' : ageOn(form.dob, TODAY_ISO) < 3 || ageOn(form.dob, TODAY_ISO) > 19 ? 'Students must be 3 to 19 years old.' : '',
      gender: form.gender ? '' : 'Choose a gender.',
      house: form.house ? '' : 'Choose a house.',
      apaarId: !form.apaarId || digits(form.apaarId).length === 12 ? '' : 'APAAR ID has 12 digits. Leave it blank if it isn’t generated yet.',
    },
    { ...Object.fromEntries(Object.entries(guardianErrors(form.guardians[0])).map(([k, v]) => [`g0-${k}`, v])), ...(form.secondGuardian ? Object.fromEntries(Object.entries(guardianErrors(form.guardians[1])).map(([k, v]) => [`g1-${k}`, v])) : {}) } as Record<string, string>,
    {
      className: form.className ? '' : 'Choose a class.',
      sectionId: form.sectionId ? '' : 'Choose a section.',
      stopName: form.routeId !== 'none' && !form.stopName ? 'Choose the pickup stop.' : '',
    },
    {
      custom:
        (form.customName.trim() && !(Number(form.customAmount) > 0)) || (!form.customName.trim() && form.customAmount)
          ? 'Give the concession a name and an amount.'
          : net <= 0
            ? 'Concessions can’t be more than the annual fee.'
            : '',
    },
  ] as Record<string, string>[]
  const err = (i: number, key: string) => (shown[i] ? errors[i][key] : '')
  const stepValid = (i: number) => Object.values(errors[i]).every((e) => !e)

  async function next() {
    setShown((s) => s.map((v, i) => (i === step ? true : v)))
    if (!stepValid(step)) return
    if (step < STEPS.length - 1) {
      setStep(step + 1)
      return
    }
    if (saving) return
    setSaving(true)
    let student: Student
    try {
      student = await addStudent({
        firstName: form.firstName,
        lastName: form.lastName,
        dob: form.dob,
        gender: form.gender as Gender,
        house: form.house,
        apaarId: digits(form.apaarId) || undefined,
        sectionId: form.sectionId,
        routeId: form.routeId === 'none' ? undefined : form.routeId,
        stopName: form.routeId === 'none' ? undefined : form.stopName,
        guardians: form.guardians.slice(0, form.secondGuardian ? 2 : 1).map((g) => ({
          name: g.name.trim(),
          relation: g.relation,
          phone: `+91 ${digits(g.phone).slice(0, 5)} ${digits(g.phone).slice(5)}`,
          email: g.email.trim() || undefined,
          language: g.language,
          hasWhatsApp: g.hasWhatsApp,
        })),
        concessions,
      }, { idempotencyKey: submissionKey })
    } catch (error) {
      toast.error('Student not added', { description: actionErrorMessage(error) })
      return
    } finally {
      setSaving(false)
    }
    const label = schoolSections.find((s) => s.id === student.sectionId) ?? getSection(student.sectionId)
    toast.success('Student added', { description: `${student.firstName} ${student.lastName} · ${label?.className}-${label?.sectionName} · Roll ${student.rollNo} · ${student.admissionNo}` })
    onOpenChange(false)
    onAdded?.(student)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="Add student"
      description={`New admission for ${school.academicYear}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {step > 0 && (
            <Button variant="outline" onClick={() => setStep(step - 1)}>
              Back
            </Button>
          )}
          <Button onClick={next} disabled={saving}>{step === STEPS.length - 1 ? 'Add student' : 'Next'}</Button>
        </>
      }
    >
      <StepIndicator steps={STEPS} current={step} className="mb-6" />

      {step === 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" htmlFor="stu-first" error={err(0, 'firstName')}>
            <Input id="stu-first" value={form.firstName} onChange={(e) => set('firstName', e.target.value)} aria-invalid={Boolean(err(0, 'firstName'))} autoFocus />
          </Field>
          <Field label="Last name" htmlFor="stu-last" error={err(0, 'lastName')}>
            <Input id="stu-last" value={form.lastName} onChange={(e) => set('lastName', e.target.value)} aria-invalid={Boolean(err(0, 'lastName'))} />
          </Field>
          <Field label="Date of birth" htmlFor="stu-dob" error={err(0, 'dob')}>
            <Input id="stu-dob" type="date" max={TODAY_ISO} value={form.dob} onChange={(e) => set('dob', e.target.value)} aria-invalid={Boolean(err(0, 'dob'))} />
          </Field>
          <Field label="Gender" htmlFor="stu-gender" error={err(0, 'gender')}>
            <Select value={form.gender} onValueChange={(v) => set('gender', v as Gender)}>
              <SelectTrigger id="stu-gender" className="w-full" aria-invalid={Boolean(err(0, 'gender'))}>
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="M">Boy</SelectItem>
                <SelectItem value="F">Girl</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="House" htmlFor="stu-house" error={err(0, 'house')}>
            <Select value={form.house} onValueChange={(v) => set('house', v)}>
              <SelectTrigger id="stu-house" className="w-full" aria-invalid={Boolean(err(0, 'house'))}>
                <SelectValue placeholder="Choose a house" />
              </SelectTrigger>
              <SelectContent>
                {HOUSES.map((h) => (
                  <SelectItem key={h} value={h}>
                    {h}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="APAAR ID (optional)" htmlFor="stu-apaar" error={err(0, 'apaarId')} hint="12 digits. Can be added later.">
            <Input id="stu-apaar" inputMode="numeric" value={form.apaarId} onChange={(e) => set('apaarId', e.target.value)} aria-invalid={Boolean(err(0, 'apaarId'))} />
          </Field>
          <p className="col-span-2 rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">The admission number is created when you add the student.</p>
        </div>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-6">
          {[0, 1].slice(0, form.secondGuardian ? 2 : 1).map((i) => {
            const g = form.guardians[i]
            return (
              <fieldset key={i} className="grid gap-4 sm:grid-cols-2">
                <legend className="col-span-2 mb-3 text-sm font-bold text-ink">{i === 0 ? 'Primary guardian' : 'Second guardian'}</legend>
                <Field label="Full name" htmlFor={`g${i}-name`} error={err(1, `g${i}-name`)}>
                  <Input id={`g${i}-name`} value={g.name} onChange={(e) => setGuardian(i, { name: e.target.value })} aria-invalid={Boolean(err(1, `g${i}-name`))} />
                </Field>
                <Field label="Relation" htmlFor={`g${i}-relation`}>
                  <Select value={g.relation} onValueChange={(v) => setGuardian(i, { relation: v as Guardian['relation'] })}>
                    <SelectTrigger id={`g${i}-relation`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="father">Father</SelectItem>
                      <SelectItem value="mother">Mother</SelectItem>
                      <SelectItem value="guardian">Guardian</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Mobile" htmlFor={`g${i}-phone`} error={err(1, `g${i}-phone`)}>
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-ink3">+91</span>
                    <Input id={`g${i}-phone`} inputMode="tel" placeholder="98450 22187" value={g.phone} onChange={(e) => setGuardian(i, { phone: e.target.value })} aria-invalid={Boolean(err(1, `g${i}-phone`))} />
                  </div>
                </Field>
                <Field label="Email (optional)" htmlFor={`g${i}-email`} error={err(1, `g${i}-email`)}>
                  <Input id={`g${i}-email`} type="email" value={g.email} onChange={(e) => setGuardian(i, { email: e.target.value })} aria-invalid={Boolean(err(1, `g${i}-email`))} />
                </Field>
                <Field label="App language" htmlFor={`g${i}-lang`}>
                  <Select value={g.language} onValueChange={(v) => setGuardian(i, { language: v as Guardian['language'] })}>
                    <SelectTrigger id={`g${i}-lang`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LANGUAGES.map((l) => (
                        <SelectItem key={l.value} value={l.value}>
                          {l.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Label className="mt-6 flex cursor-pointer items-center gap-3 font-normal text-ink">
                  <Switch checked={g.hasWhatsApp} onCheckedChange={(v) => setGuardian(i, { hasWhatsApp: v })} />
                  Uses WhatsApp on this number
                </Label>
              </fieldset>
            )
          })}
          <Button variant="outline" className="self-start" onClick={() => set('secondGuardian', !form.secondGuardian)}>
            {form.secondGuardian ? 'Remove second guardian' : 'Add second guardian'}
          </Button>
        </div>
      )}

      {step === 2 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Class" htmlFor="stu-class" error={err(2, 'className')} hint="Classes with a fee structure. Add the others in Fees first.">
            <Select value={form.className} onValueChange={(v) => setForm((f) => ({ ...f, className: v, sectionId: '' }))}>
              <SelectTrigger id="stu-class" className="w-full" aria-invalid={Boolean(err(2, 'className'))}>
                <SelectValue placeholder="Choose a class" />
              </SelectTrigger>
              <SelectContent>
                {ADMISSION_CLASSES.map((c) => (
                  <SelectItem key={c} value={c}>
                    Class {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Section" htmlFor="stu-section" error={err(2, 'sectionId')} hint={form.sectionId ? `Joins as roll ${nextRoll}` : undefined}>
            <Select value={form.sectionId} onValueChange={(v) => set('sectionId', v)} disabled={!form.className}>
              <SelectTrigger id="stu-section" className="w-full" aria-invalid={Boolean(err(2, 'sectionId'))}>
                <SelectValue placeholder={form.className ? 'Choose a section' : 'Choose a class first'} />
              </SelectTrigger>
              <SelectContent>
                {sectionsOfClass.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.className}-{s.sectionName} · {s.classTeacher}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Transport" htmlFor="stu-route">
            <Select value={form.routeId} onValueChange={(v) => setForm((f) => ({ ...f, routeId: v, stopName: '' }))}>
              <SelectTrigger id="stu-route" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No school transport</SelectItem>
                {routes.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name} · {r.area}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {route && (
            <Field label="Pickup stop" htmlFor="stu-stop" error={err(2, 'stopName')}>
              <Select value={form.stopName} onValueChange={(v) => set('stopName', v)}>
                <SelectTrigger id="stu-stop" className="w-full" aria-invalid={Boolean(err(2, 'stopName'))}>
                  <SelectValue placeholder="Choose a stop" />
                </SelectTrigger>
                <SelectContent>
                  {route.stops.map((s) => (
                    <SelectItem key={s.name} value={s.name}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
        </div>
      )}

      {step === 3 && structure && (
        <div className="flex flex-col gap-5">
          <section aria-label="Fee structure" className="rounded-card border border-line">
            <h3 className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">Class {form.className} fees, {school.academicYear}</h3>
            <ul className="divide-y divide-line text-sm">
              {heads.map((h) => (
                <li key={h.name} className="flex justify-between px-4 py-2">
                  <span className="text-ink2">{h.name}</span>
                  <span className="text-ink tabular-nums">{formatINR(h.amount)}</span>
                </li>
              ))}
              {concessions.map((c) => (
                <li key={c.name} className="flex justify-between px-4 py-2 text-fin">
                  <span>{c.name}</span>
                  <span className="tabular-nums">−{formatINR(c.amount)}</span>
                </li>
              ))}
              <li className="flex justify-between bg-paper2 px-4 py-2.5 font-bold text-ink">
                <span>Annual fee</span>
                <span className="tabular-nums">{formatINR(Math.max(0, net))}</span>
              </li>
            </ul>
          </section>

          <Field label="Concessions">
            <div className="flex flex-col gap-2.5">
              {(
                [
                  ['sibling', `Sibling discount · ${formatINR(siblingAmount)}`],
                  ['merit', `Merit scholarship · ${formatINR(meritAmount)}`],
                  ['staffWard', `Staff ward · 50% of tuition (${formatINR(Math.round(tuition / 2))})`],
                ] as const
              ).map(([key, label]) => (
                <Label key={key} className="flex cursor-pointer items-center gap-2.5 font-normal text-ink">
                  <Checkbox checked={form[key]} onCheckedChange={(c) => set(key, c === true)} />
                  {label}
                </Label>
              ))}
            </div>
          </Field>
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3">
            <Field label="Other concession (optional)" htmlFor="stu-conc-name" error={err(3, 'custom')}>
              <Input id="stu-conc-name" placeholder="e.g. RTE seat" value={form.customName} onChange={(e) => set('customName', e.target.value)} />
            </Field>
            <Field label="Amount (₹)" htmlFor="stu-conc-amount">
              <Input id="stu-conc-amount" inputMode="numeric" value={form.customAmount} onChange={(e) => set('customAmount', e.target.value.replace(/[^\d]/g, ''))} />
            </Field>
          </div>

          {net > 0 && (
            <div className="rounded-control bg-paper2 px-4 py-3 text-sm text-ink2">
              <p className="font-semibold text-ink">Instalments</p>
              <ul className="mt-1.5 flex flex-col gap-1">
                {structure.instalments.map((inst, i) => {
                  const due = inst.dueDate < TODAY_ISO ? TODAY_ISO : inst.dueDate
                  return (
                    <li key={inst.name} className="flex justify-between tabular-nums">
                      <span>
                        {inst.name} · due {due === TODAY_ISO ? 'on admission' : formatDate(parseISODate(due))}
                      </span>
                      <span className="font-semibold text-ink">{formatINR(i < 2 ? part : net - part * 2)}</span>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </SidePanel>
  )
}
