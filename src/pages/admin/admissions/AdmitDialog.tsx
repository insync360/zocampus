import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CircleCheck, UserPlus } from 'lucide-react'
import { formatINR } from '@/lib/format'
import { admissionFees } from '@/lib/admissions'
import { fullName, getClassSections, getEnquiry, getFeeAccount, routes, sectionLabel, TODAY_ISO, type Gender, type Student } from '@/mock'
import { useDataStore } from '@/store'
import { Dialog, EmptyState, MoneyText, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { classLabel } from './meta'

const NO_BUS = 'none'

interface AdmitDialogProps {
  enquiryId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Admit: section (seats left), date of birth, transport, concessions and fees → creates the student and moves the card to Admitted. */
export function AdmitDialog({ enquiryId, open, onOpenChange }: AdmitDialogProps) {
  const navigate = useNavigate()
  const admitEnquiry = useDataStore((s) => s.admitEnquiry)
  const feeSetup = useDataStore((s) => s.feeSetup)
  const rules = useDataStore((s) => s.concessionRules)
  const routeFees = useDataStore((s) => s.routeFees)
  const e = enquiryId ? getEnquiry(enquiryId) : undefined
  const sections = e ? getClassSections(e.classApplying) : []

  const [sectionId, setSectionId] = useState('')
  const [dob, setDob] = useState('')
  const [gender, setGender] = useState<Gender>('M')
  const [routeId, setRouteId] = useState(NO_BUS)
  const [stop, setStop] = useState('')
  const [ruleIds, setRuleIds] = useState<string[]>([])
  const [createLogin, setCreateLogin] = useState(true)
  const [touched, setTouched] = useState(false)
  const [done, setDone] = useState<Student | null>(null)

  // Fresh form each time it opens, prefilled from the enquiry.
  useEffect(() => {
    if (!open || !enquiryId) return
    const enq = getEnquiry(enquiryId)
    setSectionId(enq ? (getClassSections(enq.classApplying).find((s) => s.left > 0)?.id ?? '') : '')
    setDob(enq?.childDob ?? '')
    setGender(enq?.childGender ?? 'M')
    setRouteId(NO_BUS)
    setStop('')
    setRuleIds([])
    setCreateLogin(true)
    setTouched(false)
    setDone(null)
  }, [open, enquiryId])

  const route = routes.find((r) => r.id === routeId)
  const setup = e ? feeSetup.find((f) => f.className === e.classApplying) : undefined
  const routeFee = route ? routeFees.find((r) => r.routeId === route.id)?.amount : undefined
  const available = rules.filter((r) => r.active && r.kind !== 'discretionary')
  const chosen = available.filter((r) => ruleIds.includes(r.id))
  const fees = admissionFees(setup?.heads ?? [], { routeFee, rules: chosen })
  const errors = {
    section: !sectionId ? 'Choose a section.' : '',
    dob: !dob ? 'Enter the date of birth.' : dob >= TODAY_ISO ? 'The date of birth must be in the past.' : '',
  }

  function submit() {
    setTouched(true)
    if (!e || errors.section || errors.dob) return
    const student = admitEnquiry({
      enquiryId: e.id,
      sectionId,
      dob,
      gender,
      routeId: route?.id,
      stopName: route ? stop || route.stops[0].name : undefined,
      concessionRuleIds: chosen.map((r) => r.id),
    })
    if (!student) {
      toast.error('Could not admit', { description: 'This enquiry is already admitted.' })
      return
    }
    setDone(student)
    toast.success('Student admitted', { description: `${fullName(student)} · ${student.admissionNo}` })
  }

  const account = done ? getFeeAccount(done.id) : undefined
  const title = done ? 'Student created' : e ? `Admit ${e.childName}` : 'Admit'

  return (
    <Dialog
      open={open && Boolean(e)}
      onOpenChange={onOpenChange}
      size="lg"
      title={title}
      description={done ? undefined : e ? `${classLabel(e.classApplying)} · parent ${e.guardianName} · ${e.phone}` : undefined}
      footer={
        done ? (
          <>
            <Button
              variant="outline"
              onClick={() => {
                onOpenChange(false)
                navigate(`/admin/fees?student=${done.id}`)
              }}
            >
              Collect fees
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                onOpenChange(false)
                navigate(`/admin/students/${done.id}`)
              }}
            >
              Open student profile
            </Button>
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </>
        ) : sections.length === 0 ? (
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={submit}>
              <UserPlus />
              Admit
            </Button>
          </>
        )
      }
    >
      {done ? (
        <div className="flex flex-col items-center py-2 text-center">
          <CircleCheck className="size-12 text-good" strokeWidth={1.75} aria-hidden />
          <p className="mt-2 text-lg font-extrabold text-ink">Student created · Admission no. {done.admissionNo}</p>
          <p className="mt-1 text-sm text-ink2">
            {fullName(done)} joins {sectionLabel(done.sectionId)} as roll {done.rollNo}.
          </p>
          <p className="text-sm text-ink3">
            {account && account.due > 0 ? `${formatINR(account.due)} is due, starting with the admission fees today.` : 'No fees are due.'}
          </p>
          {createLogin && e && <p className="mt-3 rounded-control bg-paper2 px-3 py-2 text-sm text-ink2">Parent login details sent to {e.phone} on WhatsApp.</p>}
        </div>
      ) : !e ? null : sections.length === 0 ? (
        <EmptyState
          compact
          module="adm"
          title={`No ${classLabel(e.classApplying)} sections yet`}
          description="Admissions for this class open once its sections are set up. Keep the enquiry in Offered until then."
          action={{
            label: 'View seats',
            onClick: () => {
              onOpenChange(false)
              navigate('/admin/admissions?tab=seats')
            },
          }}
        />
      ) : (
        <div className="grid gap-6 sm:grid-cols-2">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="admit-section" className="text-ink2">
                Section
              </Label>
              <Select value={sectionId} onValueChange={setSectionId}>
                <SelectTrigger id="admit-section" aria-invalid={Boolean(touched && errors.section)} className="w-full bg-paper">
                  <SelectValue placeholder="Choose a section" />
                </SelectTrigger>
                <SelectContent>
                  {sections.map((s) => (
                    <SelectItem key={s.id} value={s.id} disabled={s.left === 0}>
                      {s.label} · {s.left} {s.left === 1 ? 'seat' : 'seats'} left
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {touched && errors.section && <p className="text-xs font-medium text-bad">{errors.section}</p>}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="admit-dob" className="text-ink2">
                  Date of birth
                </Label>
                <Input id="admit-dob" type="date" max={TODAY_ISO} value={dob} onChange={(ev) => setDob(ev.target.value)} aria-invalid={Boolean(touched && errors.dob)} />
                {touched && errors.dob && <p className="text-xs font-medium text-bad">{errors.dob}</p>}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="admit-gender" className="text-ink2">
                  Gender
                </Label>
                <Select value={gender} onValueChange={(v) => setGender(v as Gender)}>
                  <SelectTrigger id="admit-gender" className="w-full bg-paper">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="M">Boy</SelectItem>
                    <SelectItem value="F">Girl</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="admit-route" className="text-ink2">
                School bus
              </Label>
              <Select
                value={routeId}
                onValueChange={(v) => {
                  setRouteId(v)
                  setStop(routes.find((r) => r.id === v)?.stops[0].name ?? '')
                }}
              >
                <SelectTrigger id="admit-route" className="w-full bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_BUS}>No school bus</SelectItem>
                  {routes.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name} · {r.area}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {route && (
                <Select value={stop} onValueChange={setStop}>
                  <SelectTrigger aria-label="Bus stop" className="w-full bg-paper">
                    <SelectValue placeholder="Choose a stop" />
                  </SelectTrigger>
                  <SelectContent>
                    {route.stops.map((s) => (
                      <SelectItem key={s.name} value={s.name}>
                        {s.name} · pick-up {s.time}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-control border border-line p-3">
              <Checkbox checked={createLogin} onCheckedChange={(c) => setCreateLogin(c === true)} className="mt-0.5" />
              <span>
                <span className="block text-sm font-semibold text-ink">Create parent login</span>
                <span className="block text-xs text-ink3">Sends School OS login details to {e.phone} on WhatsApp.</span>
              </span>
            </label>
          </div>

          <div className="flex flex-col gap-4">
            <div>
              <p className="mb-1.5 text-sm font-medium text-ink2">Concessions</p>
              <ul className="flex flex-col gap-1.5">
                {available.map((r) => {
                  const preview = admissionFees(setup?.heads ?? [], { routeFee, rules: [r] }).concessions[0]?.amount ?? 0
                  return (
                    <li key={r.id}>
                      <label className="flex cursor-pointer items-center gap-2 text-sm text-ink2">
                        <Checkbox
                          checked={ruleIds.includes(r.id)}
                          onCheckedChange={(c) => setRuleIds((ids) => (c === true ? [...ids, r.id] : ids.filter((x) => x !== r.id)))}
                        />
                        <span className="flex-1">{r.name}</span>
                        <span className="text-xs text-ink3 tabular-nums">−{formatINR(preview)}</span>
                      </label>
                    </li>
                  )
                })}
              </ul>
            </div>

            <div className="rounded-card border border-line">
              <p className="border-b border-line px-3 py-2 text-xs font-semibold text-ink3">
                Fees for {classLabel(e.classApplying)} · joining in {fees.termNames.join(', ') || 'the last term'}
              </p>
              <dl className="flex flex-col gap-1.5 px-3 py-2.5 text-sm">
                {[...fees.oneTime, ...fees.recurring].map((h) => (
                  <div key={h.name} className="flex justify-between gap-2">
                    <dt className="text-ink2">
                      {h.name}
                      {h.name === 'Caution deposit' && <span className="text-xs text-ink3"> (refundable)</span>}
                    </dt>
                    <dd className="text-ink tabular-nums">{formatINR(h.amount)}</dd>
                  </div>
                ))}
                {fees.concessions.map((c) => (
                  <div key={c.name} className="flex justify-between gap-2">
                    <dt className="font-medium text-fin">{c.name}</dt>
                    <dd className="font-semibold text-fin tabular-nums">−{formatINR(c.amount)}</dd>
                  </div>
                ))}
                <div className="mt-1 flex justify-between gap-2 border-t border-line pt-2">
                  <dt className="font-bold text-ink">Total payable</dt>
                  <dd>
                    <MoneyText amount={fees.net} className="font-extrabold" />
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  )
}
