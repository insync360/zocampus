import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Camera, Check, Phone, Trash2, UserPlus } from 'lucide-react'
import { getPickupPersons, getStudent, type PickupPerson } from '@/mock'
import { useDataStore } from '@/store'
import { Avatar, ConfirmDialog, EmptyState, SectionCard, SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { StudentPicker } from '../transport/StudentPicker'

const RELATIONS = ['Father', 'Mother', 'Guardian', 'Grandfather', 'Grandmother', 'Uncle', 'Aunt', 'Family driver', 'Other']

/** The people allowed to collect a student from the gate, with add and remove. */
export function PickupTab() {
  const [params, setParams] = useSearchParams()
  const removePickupPerson = useDataStore((s) => s.removePickupPerson)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<PickupPerson | null>(null)
  const studentId = params.get('student') ?? undefined
  const student = studentId ? getStudent(studentId) : undefined
  const people = student ? getPickupPersons(student.id) : []

  const setStudent = (id?: string) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        if (id) p.set('student', id)
        else p.delete('student')
        return p
      },
      { replace: true },
    )

  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-xl">
        <Label htmlFor="pickup-student" className="mb-1.5 block text-ink2">
          Student
        </Label>
        <StudentPicker id="pickup-student" value={student?.id} onChange={setStudent} />
      </div>

      {!student ? (
        <EmptyState module="ops" title="Find a student" description="Search by name or admission number to see who may collect them, and add or remove people." />
      ) : (
        <SectionCard
          title={`Allowed to collect ${student.firstName}`}
          aside={`${people.length} ${people.length === 1 ? 'person' : 'people'}`}
          action={
            <Button size="sm" onClick={() => setAdding(true)}>
              <UserPlus />
              Add person
            </Button>
          }
        >
          {people.length === 0 ? (
            <EmptyState compact module="ops" title="Nobody is authorised yet" description="Add a parent or relative before the student can leave with anyone." action={{ label: 'Add person', onClick: () => setAdding(true) }} />
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3 p-4">
              {people.map((p) => (
                <li key={p.id} className="flex items-start gap-3 rounded-card border border-line p-3">
                  <Avatar name={p.name} size="lg" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-ink">{p.name}</p>
                    <p className="text-xs text-ink2">{p.relation}</p>
                    <p className="flex items-center gap-1 text-xs text-ink3 tabular-nums">
                      <Phone className="size-3" aria-hidden />
                      {p.phone}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p)}>
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      )}

      {student && <AddPersonPanel open={adding} onOpenChange={setAdding} studentId={student.id} firstName={student.firstName} />}
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={removing ? `Remove ${removing.name}?` : 'Remove person?'}
        description={student ? `They won't be allowed to collect ${student.firstName} any more.` : undefined}
        confirmLabel="Remove person"
        tone="destructive"
        onConfirm={() => {
          if (!removing) return
          removePickupPerson(removing.id)
          toast.success('Pickup person removed', { description: `${removing.name} · ${removing.relation}` })
        }}
      />
    </div>
  )
}

function AddPersonPanel({ open, onOpenChange, studentId, firstName }: { open: boolean; onOpenChange: (o: boolean) => void; studentId: string; firstName: string }) {
  const addPickupPerson = useDataStore((s) => s.addPickupPerson)
  const [name, setName] = useState('')
  const [relation, setRelation] = useState('Grandfather')
  const [phone, setPhone] = useState('')
  const [photo, setPhoto] = useState(false)
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setRelation('Grandfather')
    setPhone('')
    setPhoto(false)
    setTouched(false)
  }, [open])

  const errors = { name: !name.trim() ? 'Enter their name.' : '', phone: phone.length !== 10 ? 'Enter a 10-digit mobile number.' : '' }

  function save() {
    setTouched(true)
    if (errors.name || errors.phone) return
    addPickupPerson({ studentId, name: name.trim(), relation, phone: `+91 ${phone.slice(0, 5)} ${phone.slice(5)}` })
    toast.success('Pickup person added', { description: `${name.trim()} · ${relation} of ${firstName}` })
    onOpenChange(false)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={`Add a pickup person for ${firstName}`}
      description="The gate checks their face and phone before letting the child leave with them."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save}>Add person</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="pk-name" className="text-ink2">
            Name
          </Label>
          <Input id="pk-name" value={name} onChange={(e) => setName(e.target.value.slice(0, 60))} aria-invalid={Boolean(touched && errors.name)} />
          {touched && errors.name && <p className="text-xs font-medium text-bad">{errors.name}</p>}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pk-relation" className="text-ink2">
              Relation
            </Label>
            <Select value={relation} onValueChange={setRelation}>
              <SelectTrigger id="pk-relation" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RELATIONS.map((r) => (
                  <SelectItem key={r} value={r}>
                    {r}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pk-phone" className="text-ink2">
              Mobile number
            </Label>
            <Input id="pk-phone" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} aria-invalid={Boolean(touched && errors.phone)} />
            {touched && errors.phone && <p className="text-xs font-medium text-bad">{errors.phone}</p>}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Button variant="outline" onClick={() => setPhoto(true)}>
            {photo ? <Check /> : <Camera />}
            {photo ? 'Photo taken' : 'Take photo'}
          </Button>
          <span className="text-xs text-ink3">{photo ? 'pickup-photo.jpg is saved with the record.' : 'A photo helps the guard recognise them.'}</span>
        </div>
      </div>
    </SidePanel>
  )
}
