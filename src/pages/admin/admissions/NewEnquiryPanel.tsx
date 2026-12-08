import { useEffect, useState } from 'react'
import { ENQUIRY_DOCUMENTS, NOW_TIME, TODAY_ISO, TOMORROW_ISO, type EnquirySource } from '@/mock'
import { useDataStore } from '@/store'
import { newIdempotencyKey } from '@/lib/api'
import { assigneeOptions, OFFICE_SOURCES } from '@/data/admissions/view'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { CLASS_OPTIONS, classLabel, SOURCE_META, sourcesFor } from './meta'
import { admissionsErrorText, useAdmissions } from './source'

interface NewEnquiryPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

const UNASSIGNED = 'unassigned'

/**
 * "New enquiry" form: child, class, guardian, phone, source, notes. In the demo it lands in New with Divya Shetty and a
 * follow-up tomorrow. A real school's goes to the API (Phase 4): New, unassigned unless someone is picked, with the
 * area and PIN code that help assign it later.
 */
export function NewEnquiryPanel({ open, onOpenChange }: NewEnquiryPanelProps) {
  const addMockEnquiry = useDataStore((s) => s.addEnquiry)
  const { real, owners, canAssign, addEnquiry } = useAdmissions()
  const [area, setArea] = useState('')
  const [pin, setPin] = useState('')
  const [owner, setOwner] = useState(UNASSIGNED)
  const [saving, setSaving] = useState(false)
  const [key, setKey] = useState('')
  const [child, setChild] = useState('')
  const [cls, setCls] = useState('1')
  const [guardian, setGuardian] = useState('')
  const [phone, setPhone] = useState('')
  const [source, setSource] = useState<EnquirySource>('walk-in')
  const [notes, setNotes] = useState('')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (!open) return
    setChild('')
    setCls('1')
    setGuardian('')
    setPhone('')
    setSource('walk-in')
    setNotes('')
    setTouched(false)
    setArea('')
    setPin('')
    setOwner(UNASSIGNED)
    setKey(newIdempotencyKey())
  }, [open])

  const errors = {
    child: !child.trim() ? "Enter the child's name." : '',
    guardian: !guardian.trim() ? "Enter the parent's name." : '',
    phone: phone.length !== 10 ? 'Enter a 10-digit mobile number.' : real && !/^[6-9]/.test(phone) ? 'Enter a mobile number: it starts with 6, 7, 8 or 9.' : '',
    pin: pin && !/^[1-9]\d{5}$/.test(pin) ? 'A PIN code has 6 digits.' : '',
  }
  const valid = !errors.child && !errors.guardian && !errors.phone && !errors.pin

  async function submitReal() {
    setSaving(true)
    try {
      await addEnquiry({
        childName: child.trim(),
        classApplying: cls,
        guardianName: guardian.trim(),
        phone,
        source,
        note: notes.trim() || undefined,
        area: area.trim() || undefined,
        pinCode: pin || undefined,
        ownerId: owner === UNASSIGNED ? undefined : owner,
        idempotencyKey: key,
      })
      const ownerName = owners.find((o) => o.id === owner)?.name
      toast.success('Enquiry added', { description: `${child.trim()} · ${classLabel(cls)} · ${ownerName ? `assigned to ${ownerName}` : 'unassigned'}` })
      onOpenChange(false)
    } catch (error) {
      toast.error('Enquiry not added', { description: admissionsErrorText(error) })
    } finally {
      setSaving(false)
    }
  }

  function submit() {
    setTouched(true)
    if (!valid || saving) return
    if (real) return void submitReal()
    const at = `${TODAY_ISO}T${NOW_TIME}`
    addMockEnquiry({
      childName: child.trim(),
      classApplying: cls,
      guardianName: guardian.trim(),
      phone: `+91 ${phone.slice(0, 5)} ${phone.slice(5)}`,
      source,
      stage: 'new',
      counsellorId: 'stf-divya',
      nextFollowUp: TOMORROW_ISO,
      followUpTime: '11:00',
      notes: [{ at, text: `Enquiry received by ${SOURCE_META[source].label.toLowerCase()}.` }, ...(notes.trim() ? [{ at, text: notes.trim() }] : [])],
      documents: ENQUIRY_DOCUMENTS.map((name) => ({ name, received: false })),
    })
    toast.success('Enquiry added', { description: `${child.trim()} · ${classLabel(cls)} · follow up tomorrow` })
    onOpenChange(false)
  }

  const error = (text: string) => touched && text && <p className="text-xs font-medium text-bad">{text}</p>

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="New enquiry"
      description={real ? 'It goes into New, unassigned unless you pick someone.' : 'It goes into New, assigned to Divya Shetty, with a follow-up tomorrow.'}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving}>
            Add enquiry
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ne-child" className="text-ink2">
            Child's name
          </Label>
          <Input id="ne-child" value={child} onChange={(ev) => setChild(ev.target.value.slice(0, 60))} aria-invalid={Boolean(touched && errors.child)} />
          {error(errors.child)}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ne-class" className="text-ink2">
              Class applying for
            </Label>
            <Select value={cls} onValueChange={setCls}>
              <SelectTrigger id="ne-class" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CLASS_OPTIONS.map((c) => (
                  <SelectItem key={c} value={c}>
                    {classLabel(c)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ne-source" className="text-ink2">
              Source
            </Label>
            <Select value={source} onValueChange={(v) => setSource(v as EnquirySource)}>
              <SelectTrigger id="ne-source" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(real ? OFFICE_SOURCES : sourcesFor(false)).map((s) => (
                  <SelectItem key={s} value={s}>
                    {SOURCE_META[s].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ne-guardian" className="text-ink2">
            Parent or guardian
          </Label>
          <Input id="ne-guardian" value={guardian} onChange={(ev) => setGuardian(ev.target.value.slice(0, 60))} aria-invalid={Boolean(touched && errors.guardian)} />
          {error(errors.guardian)}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ne-phone" className="text-ink2">
            Mobile number
          </Label>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-ink3">+91</span>
            <Input
              id="ne-phone"
              inputMode="numeric"
              autoComplete="off"
              value={phone}
              onChange={(ev) => setPhone(ev.target.value.replace(/\D/g, '').slice(0, 10))}
              aria-invalid={Boolean(touched && errors.phone)}
              className="pl-11 tabular-nums"
            />
          </div>
          {error(errors.phone)}
        </div>
        {real && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ne-area" className="text-ink2">
                Area <span className="font-normal text-ink3">(optional)</span>
              </Label>
              <Input id="ne-area" value={area} onChange={(ev) => setArea(ev.target.value.slice(0, 80))} placeholder="e.g. Jayanagar" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ne-pin" className="text-ink2">
                PIN code <span className="font-normal text-ink3">(optional)</span>
              </Label>
              <Input
                id="ne-pin"
                inputMode="numeric"
                value={pin}
                onChange={(ev) => setPin(ev.target.value.replace(/\D/g, '').slice(0, 6))}
                aria-invalid={Boolean(touched && errors.pin)}
                className="tabular-nums"
              />
              {error(errors.pin)}
            </div>
          </div>
        )}
        {real && canAssign && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ne-owner" className="text-ink2">
              Assign to
            </Label>
            <Select value={owner} onValueChange={setOwner}>
              <SelectTrigger id="ne-owner" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
                {assigneeOptions(owners).map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ne-notes" className="text-ink2">
            Notes <span className="font-normal text-ink3">(optional)</span>
          </Label>
          <Textarea id="ne-notes" rows={3} value={notes} onChange={(ev) => setNotes(ev.target.value.slice(0, 400))} placeholder="e.g. Moving from Pune in October, needs the school bus" />
        </div>
      </div>
    </SidePanel>
  )
}
