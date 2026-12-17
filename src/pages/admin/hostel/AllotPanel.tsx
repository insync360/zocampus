import { useMemo, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import type { ApiHostelLayout } from '@shared/hostel'
import {
  allotErrorText,
  allotOfferFor,
  boardersOf,
  chargeDraft,
  checkCharge,
  findBed,
  freeBeds,
  placeText,
  waitingForAccount,
  WAITING_TEXT,
  type BedPlace,
  type ChargeCheck,
  type ChargeDraft,
} from '@/data/hostel/view'
import { useAllot, useStudentAllotments } from '@/data/hostel/hooks'
import { useStudentsListLoader } from '@/data/people/loaders'
import { apiIdOf, cachedStudents } from '@/data/people/read'
import { feesToday } from '@/data/fees/counter-read'
import { fullName, sectionLabel } from '@/mock'
import { SidePanel, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ChargeFields } from './ChargeFields'

/** A student who may be given a bed: their API id, and what the picker shows. */
export interface AllotStudent {
  id: string
  name: string
  classLabel: string
  admissionNo: string
  gender: 'M' | 'F'
}

const MATCHES_MAX = 8

/** Allot a bed: from an empty bed on the map (`bedId`), or from the Boarders tab (null: choose the bed here). */
export function AllotPanel({ layout, target, onClose }: { layout: ApiHostelLayout; target: { bedId: string | null } | null; onClose: () => void }) {
  return (
    <SidePanel open={target !== null} onOpenChange={(o) => !o && onClose()} title="Allot a bed" description="A student into a free bed from today, with the hostel fee.">
      {target && <AllotLoader key={target.bedId ?? 'choose'} layout={layout} bedId={target.bedId} onDone={onClose} />}
    </SidePanel>
  )
}

function AllotLoader({ layout, bedId, onDone }: { layout: ApiHostelLayout; bedId: string | null; onDone: () => void }) {
  const loader = useStudentsListLoader()
  const boarders = useMemo(() => new Set(boardersOf(layout).map((b) => b.studentId)), [layout])
  const ready = loader.status === 'success'
  const students = useMemo(
    () =>
      ready
        ? cachedStudents().flatMap((s): AllotStudent[] => {
            const id = apiIdOf(s.id)
            if (!id || boarders.has(id) || (s.status && s.status !== 'active')) return []
            return [{ id, name: fullName(s), classLabel: sectionLabel(s.sectionId), admissionNo: s.admissionNo, gender: s.gender }]
          })
        : [],
    [ready, boarders],
  )
  if (loader.status === 'error') {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-bad">The students did not load.</p>
        <Button variant="outline" onClick={loader.retry}>
          Try again
        </Button>
      </div>
    )
  }
  if (!ready) return <Skeleton className="h-64 w-full" />
  return <AllotForm layout={layout} bedId={bedId} students={students} today={feesToday()} onDone={onDone} />
}

interface FormProps {
  layout: ApiHostelLayout
  /** The bed chosen on the map, or null to choose one here. */
  bedId: string | null
  students: readonly AllotStudent[]
  /** Today in India (the server's clock). */
  today: string
  onDone: () => void
}

/** The form's state and the write; AllotFormView draws it. */
export function AllotForm({ layout, bedId, students, today, onDone }: FormProps) {
  const allot = useAllot()
  const [query, setQuery] = useState('')
  const [student, setStudent] = useState<AllotStudent | null>(null)
  const [chosen, setChosen] = useState(bedId ?? '')
  const place = chosen ? findBed(layout, chosen) : null
  // Whether this year's hostel fee is on the student's account already (left, then back): then 0 is offered.
  const stays = useStudentAllotments(student?.id)
  const feeOnAccount = student ? stays.data?.hostelFeeOnAccount : false
  // The server's offer: the room's category this year (resolved by name, as the API charges it), or 0 (above).
  const offer = place ? allotOfferFor(place.room, feeOnAccount) : { offeredPaise: null, note: null }
  const offered = offer.offeredPaise
  // The fee opens at the offer, and again whenever another bed (or a student with this year's fee) is chosen.
  const draftKey = `${chosen}:${offer.note ? 'covered' : ''}`
  const [draft, setDraft] = useState<{ key: string; value: ChargeDraft }>(() => ({ key: draftKey, value: chargeDraft(offered, today) }))
  const value = draft.key === draftKey ? draft.value : chargeDraft(offered, today)
  const [showErrors, setShowErrors] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const q = query.trim().toLowerCase()
  const matches = q ? students.filter((s) => s.name.toLowerCase().includes(q) || s.admissionNo.toLowerCase().includes(q)).slice(0, MATCHES_MAX) : []
  const bedOptions = bedId ? [] : freeBeds(layout, student?.gender)
  // A bed chosen on the map in a building for the other gender (the server would refuse it).
  const wrongBuilding = Boolean(student && place && bedId && !freeBeds(layout, student.gender).some((p) => p.bed.id === bedId))
  const check = checkCharge(offered, value)

  function submit(ev: FormEvent) {
    ev.preventDefault()
    setShowErrors(true)
    if (!student || !place || !check.body) return
    setError(null)
    const amountPaise = check.body.amountPaise
    allot.mutate(
      { studentId: student.id, bedId: place.bed.id, charge: check.body },
      {
        onSuccess: (allotment) => {
          toast.success('Bed allotted', {
            description: waitingForAccount(allotment, amountPaise) ? WAITING_TEXT : `${student.name} · ${placeText(place)}`,
          })
          onDone()
        },
        onError: (e) => setError(allotErrorText(e)),
      },
    )
  }

  return (
    <AllotFormView
      presetPlace={bedId ? place : null}
      bedOptions={bedOptions}
      bedId={chosen}
      onBed={(id) => setChosen(id)}
      query={query}
      onQuery={setQuery}
      matches={matches}
      student={student}
      onStudent={(s) => {
        setStudent(s)
        setQuery('')
        // A bed chosen here that the student can't have is cleared.
        if (s && !bedId && chosen && !freeBeds(layout, s.gender).some((p) => p.bed.id === chosen)) setChosen('')
      }}
      wrongBuilding={wrongBuilding}
      offered={offered}
      offerNote={offer.note}
      draft={value}
      onDraft={(next) => setDraft({ key: draftKey, value: next })}
      check={check}
      showErrors={showErrors}
      error={error}
      // Wait for the student's fee state, so the offer sent is the one shown.
      pending={allot.isPending || (Boolean(student) && stays.isLoading)}
      onSubmit={submit}
      onCancel={onDone}
    />
  )
}

export interface AllotFormViewProps {
  /** The bed chosen on the map (fixed), or null when the bed is chosen from `bedOptions`. */
  presetPlace: BedPlace | null
  bedOptions: BedPlace[]
  bedId: string
  onBed: (bedId: string) => void
  query: string
  onQuery: (q: string) => void
  matches: readonly AllotStudent[]
  student: AllotStudent | null
  onStudent: (s: AllotStudent | null) => void
  wrongBuilding: boolean
  offered: number | null
  /** Why the offer is 0: this year's hostel fee is already on the student's account. */
  offerNote?: string | null
  draft: ChargeDraft
  onDraft: (d: ChargeDraft) => void
  check: ChargeCheck
  showErrors: boolean
  /** The server's refusal (bed_taken, gender_mismatch …), in its words. */
  error: string | null
  pending: boolean
  onSubmit: (ev: FormEvent) => void
  onCancel: () => void
}

export function AllotFormView(p: AllotFormViewProps) {
  const place = p.presetPlace ?? p.bedOptions.find((o) => o.bed.id === p.bedId) ?? null
  return (
    <form className="space-y-5" onSubmit={p.onSubmit} noValidate>
      <StudentPicker {...p} />
      {p.presetPlace ? (
        <div className="rounded-control bg-hos-tint px-3 py-2.5 text-sm text-ink">
          <span className="font-semibold">Bed:</span> {placeText(p.presetPlace)}
        </div>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="al-bed" className="text-ink2">
            Bed
          </Label>
          {p.bedOptions.length === 0 ? (
            <p className="text-sm text-ink3">
              {p.student ? `No free beds for ${p.student.name}. Free a bed, or add rooms in the layout designer.` : 'No free beds. Free a bed, or add rooms in the layout designer.'}
            </p>
          ) : (
            <Select value={p.bedId} onValueChange={p.onBed}>
              <SelectTrigger id="al-bed" className="w-full bg-paper" aria-invalid={p.showErrors && !place}>
                <SelectValue placeholder="Choose a free bed" />
              </SelectTrigger>
              <SelectContent>
                {p.bedOptions.map((o) => (
                  <SelectItem key={o.bed.id} value={o.bed.id}>
                    {placeText(o)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {p.showErrors && !place && p.bedOptions.length > 0 && <p className="text-xs text-bad">Choose a bed.</p>}
        </div>
      )}
      {p.wrongBuilding && p.student && (
        <p className="rounded-control bg-warn/10 px-3 py-2 text-sm text-ink">
          This building is not for {p.student.gender === 'M' ? 'boys' : 'girls'}. Choose a bed in another building.
        </p>
      )}
      {place && (
        <ChargeFields
          id="al"
          offeredPaise={p.offered}
          offerLabel="The room's yearly hostel fee"
          note={p.offerNote ?? null}
          value={p.draft}
          onChange={p.onDraft}
          check={p.check}
          showErrors={p.showErrors}
        />
      )}
      {p.error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {p.error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={p.onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={p.pending}>
          Allot bed
        </Button>
      </div>
    </form>
  )
}

function StudentPicker({ query, onQuery, matches, student, onStudent, showErrors }: AllotFormViewProps) {
  if (student) {
    return (
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-ink2">Student</p>
        <div className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2">
          <span className="min-w-0 text-sm">
            <span className="font-semibold text-ink">{student.name}</span>
            <span className="text-ink3"> · {student.classLabel} · {student.admissionNo}</span>
          </span>
          <Button type="button" size="sm" variant="ghost" onClick={() => onStudent(null)} aria-label={`Change student (${student.name})`}>
            <X className="size-4" aria-hidden /> Change
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div className="space-y-1.5">
      <Label htmlFor="al-student" className="text-ink2">
        Student
      </Label>
      <Input
        id="al-student"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder="Search by name or admission no"
        autoComplete="off"
        aria-invalid={showErrors}
        aria-describedby={showErrors ? 'al-student-err' : undefined}
      />
      {showErrors && (
        <p id="al-student-err" className="text-xs text-bad">
          Choose the student.
        </p>
      )}
      {query.trim() && (
        <ul className="divide-y divide-line rounded-control border border-line" aria-label="Matching students">
          {matches.length === 0 ? (
            <li className="px-3 py-2.5 text-sm text-ink3">No student without a bed matches “{query.trim()}”.</li>
          ) : (
            matches.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => onStudent(s)} className="w-full px-3 py-2.5 text-left text-sm hover:bg-hos-tint focus-visible:outline-2">
                  <span className="font-semibold text-ink">{s.name}</span>
                  <span className="text-ink3"> · {s.classLabel} · {s.admissionNo}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}
