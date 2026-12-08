import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useVisitsQuery } from '@/data/admissions/hooks'
import { visitPeople, visitsInTimeOrder } from '@/data/admissions/view'
import { EmptyState, Skeleton } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAdmissions } from './source'
import { VisitList } from './VisitList'

const EVERYONE = 'everyone'

/**
 * Visits (Phase 4, real schools, admissions.visits.view): a person and a day, and their visits in the order they
 * were made, with photos, flags and the place. A family's name opens its enquiry.
 */
export function VisitsTab({ onOpenLead }: { onOpenLead: (id: string) => void }) {
  const { owners, today, getEnquiry } = useAdmissions()
  const field = owners.filter((o) => o.field)
  const [person, setPerson] = useState(EVERYONE)
  const [date, setDate] = useState(today)
  const query = useVisitsQuery({ personId: person === EVERYONE ? undefined : person, date: date || undefined }, Boolean(date))
  // Everyone's visits that day (the same query when Everyone is picked): someone whose switch is now off, or who has
  // left, still has their past visits, so they stay pickable (review M3).
  const everyone = useVisitsQuery({ date: date || undefined }, Boolean(date))
  const people = visitPeople(field.length ? field : owners, everyone.data ?? [])
  const visits = visitsInTimeOrder(query.data ?? [])
  const flagged = visits.filter((v) => v.flags.length > 0).length

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="visits-person" className="text-xs text-ink3">
            Person
          </Label>
          <Select value={person} onValueChange={setPerson}>
            <SelectTrigger id="visits-person" className="w-64 bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={EVERYONE}>Everyone</SelectItem>
              {people.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="visits-day" className="text-xs text-ink3">
            Day
          </Label>
          <Input id="visits-day" type="date" max={today} value={date} onChange={(ev) => setDate(ev.target.value)} className="w-44 bg-paper" />
        </div>
        {query.data && (
          <p className="pb-2 text-sm text-ink2">
            {visits.length} {visits.length === 1 ? 'visit' : 'visits'}
            {flagged ? ` · ${flagged} flagged` : ''}
          </p>
        )}
      </div>

      {!date ? (
        <EmptyState compact module="adm" title="Pick a day" description="Choose the day to see its visits." />
      ) : query.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : query.isError ? (
        <EmptyState
          compact
          module="adm"
          title="Visits didn't load"
          description="Check the connection and try again."
          action={{ label: 'Try again', onClick: () => void query.refetch() }}
        />
      ) : (
        <VisitList
          visits={visits}
          familyOf={(v) => {
            const e = getEnquiry(v.leadId)
            return { name: e?.childName ?? 'Family', onOpen: e ? () => onOpenLead(e.id) : undefined }
          }}
          empty={
            <EmptyState
              compact
              module="adm"
              title="No visits that day"
              description={person === EVERYONE ? 'Nobody recorded a visit. Try another day.' : 'This person recorded no visits. Try another day or person.'}
              action={date !== today ? { label: 'Show today', onClick: () => setDate(today) } : undefined}
            />
          }
        />
      )}
      {field.length === 0 && (
        <p className="text-xs text-ink3">
          Nobody does field visits yet. Turn on "Admissions visits" on a staff profile, or invite a sales executive.{' '}
          <Button variant="link" size="sm" className="h-auto p-0" asChild>
            <Link to="/admin/staff">Open Staff</Link>
          </Button>
        </p>
      )}
    </div>
  )
}
