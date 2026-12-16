import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { WARDENS_MAX, type ApiHostelBuilding } from '@shared/hostel'
import { peopleApi } from '@/data/people/api'
import { useSetWardens } from '@/data/hostel/hooks'
import { hostelErrorText } from '@/data/hostel/view'
import { Avatar, EmptyState, SidePanel, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'

interface Props {
  building: ApiHostelBuilding | null
  onClose: () => void
}

/** Who the wardens of a building are: staff of the school, up to WARDENS_MAX. Saves the building's whole list. */
export function WardensPanel({ building, onClose }: Props) {
  return (
    <SidePanel
      open={building !== null}
      onOpenChange={(o) => !o && onClose()}
      title={building ? `Wardens of ${building.name}` : 'Wardens'}
      description="A warden takes the night roll call in the app, for this building only."
    >
      {building && <WardensForm key={building.id} building={building} onClose={onClose} />}
    </SidePanel>
  )
}

function WardensForm({ building, onClose }: { building: ApiHostelBuilding; onClose: () => void }) {
  const staff = useQuery({ queryKey: ['hostel', 'staff'], queryFn: () => peopleApi.allStaff(), staleTime: 60_000 })
  const save = useSetWardens()
  const [chosen, setChosen] = useState<string[]>(building.wardens.map((w) => w.staffId))
  const [q, setQ] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setError(null), [chosen])

  const people = (staff.data ?? []).filter((s) => s.name.toLowerCase().includes(q.trim().toLowerCase()))
  const toggle = (id: string, on: boolean) => setChosen((c) => (on ? [...c, id] : c.filter((x) => x !== id)))
  const before = building.wardens.map((w) => w.staffId).sort().join()
  const changed = before !== [...chosen].sort().join()

  return (
    <div className="space-y-4 px-5 py-5">
      <Input aria-label="Search staff" placeholder="Search staff by name" value={q} onChange={(e) => setQ(e.target.value)} />
      {staff.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : staff.isError ? (
        <p role="alert" className="text-sm text-bad">Staff could not be loaded. Close this and try again.</p>
      ) : people.length === 0 ? (
        <EmptyState compact title="No staff found" description={q ? 'Clear the search to see everyone.' : 'Add staff first, then list them as wardens here.'} />
      ) : (
        <ul className="max-h-[50vh] divide-y divide-line overflow-y-auto rounded-control border border-line">
          {people.map((s) => {
            const on = chosen.includes(s.id)
            return (
              <li key={s.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5">
                  <Checkbox checked={on} disabled={!on && chosen.length >= WARDENS_MAX} onCheckedChange={(v) => toggle(s.id, v === true)} aria-label={s.name} />
                  <Avatar name={s.name} size="sm" />
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">
                    {s.name}
                    {s.designation && <span className="text-ink3"> · {s.designation}</span>}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-sm text-ink3">
        {chosen.length} of {WARDENS_MAX} chosen.
      </p>
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button
          disabled={!changed || save.isPending}
          onClick={() =>
            save.mutate(
              { id: building.id, staffIds: chosen },
              { onSuccess: () => { toast.success('Wardens saved'); onClose() }, onError: (e) => setError(hostelErrorText(e)) },
            )
          }
        >
          Save wardens
        </Button>
      </div>
    </div>
  )
}
