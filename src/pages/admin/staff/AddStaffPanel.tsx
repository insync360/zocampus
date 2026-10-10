import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatINR } from '@/lib/format'
import { DEPARTMENTS, getAllStaff, getSalaryTemplates, payrollNextEffective, previewSalaryFor, school, schoolSections, subjects, TODAY_ISO, type EmploymentType, type Gender, type SalaryTemplateId, type Staff } from '@/mock'
import { newIdempotencyKey } from '@/lib/api'
import { actionErrorMessage, usePeopleActions } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { usePayrollActions } from '@/data/payroll/actions'
import { useSalarySetupStatus } from '@/data/payroll/loaders'
import { salarySetupLoaded, salarySetupRefused } from '@/data/payroll/read'
import { SidePanel, StepIndicator, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { componentValue } from '@/pages/admin/hr/meta'
import { Field } from '../students/studentsUi'

const STEPS = ['Personal', 'Role & subjects', 'Salary structure']
const EMPLOYMENT: EmploymentType[] = ['Permanent', 'Probation', 'Contract']

interface Form {
  name: string
  gender: Gender | ''
  phone: string
  email: string
  joiningDate: string
  employmentType: EmploymentType
  qualification: string
  type: Staff['type']
  department: string
  designation: string
  subjectIds: string[]
  sectionIds: string[]
  reportingTo: string
  templateId: SalaryTemplateId | ''
  basic: string
}

const blank = (): Form => ({
  name: '',
  gender: '',
  phone: '',
  email: '',
  joiningDate: TODAY_ISO,
  employmentType: 'Probation',
  qualification: '',
  type: 'teaching',
  department: '',
  designation: '',
  subjectIds: [],
  sectionIds: [],
  reportingTo: 'stf-meera',
  templateId: '',
  basic: '',
})

const digits = (s: string) => s.replace(/\D/g, '')
const total = (items: { amount: number }[]) => items.reduce((s, i) => s + i.amount, 0)

/**
 * Add staff: a wide SidePanel in three validated steps. Step 3 uses HR's salary templates (Payroll → Structures): the
 * template's rules and the basic pay make the salary on the staff record, and the template is assigned from the joining date.
 */
export function AddStaffPanel({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (open: boolean) => void; onAdded?: (s: Staff) => void }) {
  const { addStaff } = usePeopleActions()
  const [saving, setSaving] = useState(false)
  // One key per opening of the panel: retrying a submission whose answer was lost can't add the person twice.
  const [submissionKey, setSubmissionKey] = useState(newIdempotencyKey)
  // Prompt 29: HR's templates and the structure's assignment go through the payroll API in a real session. A role
  // that may not see pay has no templates there: the person is added without a structure (Payroll → Structures).
  const apiSession = useDataSource() === 'api'
  const { assignSalaryTemplate } = usePayrollActions()
  const setupStatus = useSalarySetupStatus(open)
  const templates = getSalaryTemplates()
  // "No templates" only once the server has said so (refused for the role, or none); while the setup is still loading
  // the salary step waits rather than guess. A load that failed adds the person without a structure, and says so.
  const setupKnown = !apiSession || salarySetupLoaded() || salarySetupRefused() || setupStatus.failed
  const noTemplates = apiSession && setupKnown && templates.length === 0
  const [step, setStep] = useState(0)
  const [shown, setShown] = useState([false, false, false])
  const [form, setForm] = useState<Form>(blank)

  useEffect(() => {
    if (!open) return
    setStep(0)
    setShown([false, false, false])
    setForm(blank())
    setSubmissionKey(newIdempotencyKey())
  }, [open])

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))
  const toggle = (k: 'subjectIds' | 'sectionIds', id: string) => setForm((f) => ({ ...f, [k]: f[k].includes(id) ? f[k].filter((x) => x !== id) : [...f[k], id] }))

  const template = templates.find((t) => t.id === form.templateId)
  const basic = Number(form.basic) || 0
  const salary = template && basic ? previewSalaryFor(template.id, basic) : undefined
  const gross = salary ? salary.basic + total(salary.allowances) : 0
  const deductions = salary ? total(salary.deductions) : 0
  const extras = template?.components.filter((c) => c.kind !== 'fixed') ?? []
  const managers = getAllStaff().filter((s) => ['stf-meera', 'stf-ramesh', 'stf-shalini', 'stf-imran'].includes(s.id))

  const errors: Record<string, string>[] = [
    {
      name: form.name.trim().split(/\s+/).length >= 2 ? '' : 'Enter the full name (first and last).',
      gender: form.gender ? '' : 'Choose one.',
      phone: digits(form.phone).length === 10 ? '' : 'Enter a 10-digit mobile number.',
      email: !form.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()) ? '' : 'Enter a valid email or leave it blank.',
      joiningDate: form.joiningDate ? '' : 'Enter the joining date.',
    },
    {
      department: form.department ? '' : 'Choose a department.',
      designation: form.designation.trim() ? '' : 'Enter the designation, e.g. "Mathematics teacher".',
      subjectIds: form.type === 'teaching' && !form.subjectIds.length ? 'Choose at least one subject.' : '',
    },
    {
      templateId: form.templateId || noTemplates ? '' : 'Choose a salary structure.',
      basic: !template ? '' : basic < template.basicRange[0] || basic > template.basicRange[1] ? `Basic pay for ${template.name} is ${formatINR(template.basicRange[0])} to ${formatINR(template.basicRange[1])}.` : '',
    },
  ]
  const err = (i: number, k: string) => (shown[i] ? errors[i][k] : '')

  function chooseTemplate(id: string) {
    const t = templates.find((x) => x.id === id)
    setForm((f) => ({ ...f, templateId: id as SalaryTemplateId, basic: f.basic || (t ? String(t.basicRange[0]) : '') }))
  }

  async function next() {
    setShown((s) => s.map((v, i) => (i === step ? true : v)))
    if (Object.values(errors[step]).some(Boolean)) return
    if (step < 2) {
      const usual = form.type === 'teaching' ? 'tgt' : 'office'
      if (step === 1 && !form.templateId && templates.some((t) => t.id === usual)) chooseTemplate(usual)
      setStep(step + 1)
      return
    }
    if (saving || (!noTemplates && (!salary || !form.templateId))) return
    const d = digits(form.phone)
    setSaving(true)
    let member: Staff
    try {
      member = await addStaff({
        name: form.name,
        gender: form.gender as Gender,
        phone: `+91 ${d.slice(0, 5)} ${d.slice(5)}`,
        email: form.email.trim() || undefined,
        joiningDate: form.joiningDate,
        employmentType: form.employmentType,
        qualification: form.qualification,
        type: form.type,
        department: form.department,
        designation: form.designation,
        subjectIds: form.type === 'teaching' ? form.subjectIds : [],
        sectionIds: form.type === 'teaching' ? form.sectionIds : [],
        reportingTo: form.reportingTo || undefined,
        salary: salary ?? { basic, allowances: [], deductions: [] },
      }, { idempotencyKey: submissionKey })
    } catch (error) {
      toast.error('Staff not added', { description: actionErrorMessage(error) })
      return
    } finally {
      setSaving(false)
    }
    if (form.templateId) {
      // A structure takes effect from a payroll month that isn't locked: the joining month, or the earliest open one.
      const earliest = payrollNextEffective()
      const from = apiSession && form.joiningDate < earliest ? earliest : form.joiningDate
      try {
        await assignSalaryTemplate(member.id, form.templateId, from)
      } catch (error) {
        // The person is on the staff either way; the structure can be assigned in Payroll → Structures.
        toast.info('Salary structure not assigned', { description: actionErrorMessage(error) })
      }
    }
    toast.success('Staff added', { description: `${member.name} · ${member.employeeId} · ${member.designation}` })
    onOpenChange(false)
    onAdded?.(member)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="Add staff"
      description={`New joiner for ${school.academicYear}`}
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
          <Button onClick={next} disabled={saving || (step >= 1 && !setupKnown)}>
            {step >= 1 && !setupKnown ? 'Loading salary structures…' : step === 2 ? 'Add staff' : 'Next'}
          </Button>
        </>
      }
    >
      <StepIndicator steps={STEPS} current={step} className="mb-6" />

      {step === 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name" htmlFor="st-name" error={err(0, 'name')} className="col-span-2">
            <Input id="st-name" value={form.name} onChange={(e) => set('name', e.target.value)} autoFocus />
          </Field>
          <Field label="Gender" htmlFor="st-gender" error={err(0, 'gender')}>
            <Select value={form.gender} onValueChange={(v) => set('gender', v as Gender)}>
              <SelectTrigger id="st-gender" className="w-full">
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="F">Woman</SelectItem>
                <SelectItem value="M">Man</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Mobile" htmlFor="st-phone" error={err(0, 'phone')}>
            <Input id="st-phone" inputMode="tel" placeholder="98450 22187" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          </Field>
          <Field label="Email (optional)" htmlFor="st-email" error={err(0, 'email')} hint="A school address is created if left blank.">
            <Input id="st-email" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} />
          </Field>
          <Field label="Joining date" htmlFor="st-join" error={err(0, 'joiningDate')}>
            <Input id="st-join" type="date" value={form.joiningDate} onChange={(e) => set('joiningDate', e.target.value)} />
          </Field>
          <Field label="Employment" htmlFor="st-emp">
            <Select value={form.employmentType} onValueChange={(v) => set('employmentType', v as EmploymentType)}>
              <SelectTrigger id="st-emp" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EMPLOYMENT.map((e) => (
                  <SelectItem key={e} value={e}>
                    {e}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Qualification (optional)" htmlFor="st-qual">
            <Input id="st-qual" placeholder="e.g. M.Sc. Mathematics, B.Ed." value={form.qualification} onChange={(e) => set('qualification', e.target.value)} />
          </Field>
        </div>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-4">
          <div role="radiogroup" aria-label="Staff type" className="grid grid-cols-2 gap-2">
            {(['teaching', 'non-teaching'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={form.type === t}
                onClick={() => setForm((f) => ({ ...f, type: t, reportingTo: t === 'teaching' ? 'stf-meera' : 'stf-ramesh' }))}
                className={cn('h-control cursor-pointer rounded-control border text-sm font-semibold capitalize', form.type === t ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2')}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Department" htmlFor="st-dept" error={err(1, 'department')}>
              <Select value={form.department} onValueChange={(v) => set('department', v)}>
                <SelectTrigger id="st-dept" className="w-full">
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {DEPARTMENTS.map((d) => (
                    <SelectItem key={d} value={d}>
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Designation" htmlFor="st-desig" error={err(1, 'designation')}>
              <Input id="st-desig" value={form.designation} onChange={(e) => set('designation', e.target.value)} />
            </Field>
            <Field label="Reports to" htmlFor="st-report">
              <Select value={form.reportingTo} onValueChange={(v) => set('reportingTo', v)}>
                <SelectTrigger id="st-report" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {managers.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name} · {m.designation}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          {form.type === 'teaching' && (
            <>
              <Field label="Subjects" error={err(1, 'subjectIds')}>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Subjects">
                  {subjects.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={form.subjectIds.includes(s.id)}
                      onClick={() => toggle('subjectIds', s.id)}
                      className={cn('cursor-pointer rounded-full px-3 py-1 text-sm font-semibold ring-1 ring-inset', form.subjectIds.includes(s.id) ? 'bg-aca-tint text-aca ring-aca/30' : 'text-ink2 ring-line hover:bg-paper2')}
                    >
                      {s.shortName ?? s.name}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="Sections (optional)" hint="The timetable is built in Timetable; this is who they'll teach.">
                <div className="grid grid-cols-8 gap-1.5" role="group" aria-label="Sections">
                  {schoolSections.map((s) => {
                    const on = form.sectionIds.includes(s.id)
                    return (
                      <button
                        key={s.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggle('sectionIds', s.id)}
                        className={cn('cursor-pointer rounded-control py-1 text-xs font-semibold ring-1 ring-inset', on ? 'bg-role-tint text-role ring-role/30' : 'text-ink2 ring-line hover:bg-paper2')}
                      >
                        {s.className}-{s.sectionName}
                      </button>
                    )
                  })}
                </div>
              </Field>
            </>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4">
            <Field label="Salary structure" htmlFor="st-template" error={err(2, 'templateId')} hint="HR's templates (Payroll → Structures).">
              <Select value={form.templateId} onValueChange={chooseTemplate}>
                <SelectTrigger id="st-template" className="w-full">
                  <SelectValue placeholder="Choose a template" />
                </SelectTrigger>
                <SelectContent>
                  {templates.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name} · {t.description}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              label="Basic pay (₹ a month)"
              htmlFor="st-basic"
              error={err(2, 'basic')}
              hint={template ? `${formatINR(template.basicRange[0])} to ${formatINR(template.basicRange[1])}` : undefined}
            >
              <Input id="st-basic" inputMode="numeric" value={form.basic} onChange={(e) => set('basic', digits(e.target.value))} />
            </Field>
          </div>
          {salary && (
            <section aria-label="Salary structure" className="rounded-card border border-line">
              <h3 className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">Monthly salary · {template?.name}</h3>
              <ul className="divide-y divide-line text-sm">
                {[{ name: 'Basic', amount: salary.basic }, ...salary.allowances].map((a) => (
                  <li key={a.name} className="flex justify-between px-4 py-2">
                    <span className="text-ink2">{a.name}</span>
                    <span className="text-ink tabular-nums">{formatINR(a.amount)}</span>
                  </li>
                ))}
                <li className="flex justify-between bg-paper2 px-4 py-2.5 font-bold text-ink">
                  <span>Gross</span>
                  <span className="tabular-nums">{formatINR(gross)}</span>
                </li>
                {salary.deductions.map((d) => (
                  <li key={d.name} className="flex justify-between px-4 py-2">
                    <span className="text-ink2">{d.name}</span>
                    <span className="text-ink tabular-nums">{formatINR(d.amount)}</span>
                  </li>
                ))}
                <li className="flex justify-between px-4 py-2.5 font-semibold text-ink2">
                  <span>Total deductions</span>
                  <span className="tabular-nums">{formatINR(deductions)}</span>
                </li>
                <li className="flex justify-between bg-fin-tint px-4 py-3 font-extrabold text-fin">
                  <span>Net pay</span>
                  <span className="tabular-nums">{formatINR(gross - deductions)}</span>
                </li>
              </ul>
            </section>
          )}
          {extras.length > 0 && (
            <p className="text-sm text-ink2">
              Also paid when they occur: {extras.map((c) => `${c.name} (${componentValue(c).toLowerCase()})`).join(', ')}.
            </p>
          )}
          <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">Pay starts from the joining date. The first payslip comes with the next salary run in Payroll.</p>
        </div>
      )}
    </SidePanel>
  )
}
