// Field visits as the office sees them (Phase 4): the photo (a short-lived link from GET /visits/:id/photo), the time,
// who visited, the outcome and note, the consent, any flags (a warn pill with one line each), and the place as
// coordinates with the accuracy and an "Open in Google Maps" link. No paid map service, no map image.
// Shown only to those with admissions.visits.view (never front office); the API leaves the coordinates out for anyone
// else anyway.
import type { ReactNode } from 'react'
import { Camera, ExternalLink, ImageOff, MapPin } from 'lucide-react'
import type { ApiVisit } from '@shared/admissions-field'
import { formatDate, formatTime, parseISODate } from '@/lib/format'
import { useLeadVisitsQuery, useVisitPhotoQuery } from '@/data/admissions/hooks'
import { coordsText, FLAG_META, istLocal, mapsLink, OUTCOME_LABEL, visitsNewestFirst } from '@/data/admissions/view'
// The components' own files rather than '@/components/app', so this renders in a Node test (the barrel loads toasts).
import { EmptyState } from '@/components/app/EmptyState'
import { Skeleton } from '@/components/app/Skeleton'
import { StatusPill } from '@/components/app/StatusPill'
import { Button } from '@/components/ui/button'

/** A lead's visits, newest first (the enquiry panel). */
export function LeadVisits({ leadId }: { leadId: string }) {
  const query = useLeadVisitsQuery(leadId, true)
  if (query.isPending) return <Skeleton className="h-24 w-full" />
  if (query.isError)
    return (
      <div className="flex items-center gap-3 text-sm text-ink2">
        Visits didn't load.
        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    )
  return <VisitList visits={visitsNewestFirst(query.data)} empty={<p className="text-sm text-ink3">No home visits recorded yet.</p>} />
}

interface VisitListProps {
  visits: ApiVisit[]
  /** The family's name for each visit (the Visits tab, where visits of many families are listed). */
  familyOf?: (v: ApiVisit) => { name: string; onOpen?: () => void } | undefined
  empty?: ReactNode
}

/** Visits in the order given. */
export function VisitList({ visits, familyOf, empty }: VisitListProps) {
  if (!visits.length) return <>{empty ?? <EmptyState compact module="adm" title="No visits" description="Visits recorded in the ZoCampus app show here." />}</>
  return (
    <ol className="flex flex-col gap-3" aria-label="Visits">
      {visits.map((v) => (
        <li key={v.id}>
          <VisitItem v={v} family={familyOf?.(v)} />
        </li>
      ))}
    </ol>
  )
}

function VisitItem({ v, family }: { v: ApiVisit; family?: { name: string; onOpen?: () => void } }) {
  const at = istLocal(v.capturedAt)
  const coords = coordsText(v)
  return (
    <article data-visit={v.id} className="flex gap-3 rounded-control border border-line bg-paper p-3">
      <VisitPhoto v={v} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-2">
          {family &&
            (family.onOpen ? (
              <button type="button" onClick={family.onOpen} className="cursor-pointer rounded-sm font-bold text-ink hover:underline">
                {family.name}
              </button>
            ) : (
              <span className="font-bold text-ink">{family.name}</span>
            ))}
          <span className="font-semibold text-ink">
            {formatDate(parseISODate(at.slice(0, 10)))}, {formatTime(at.slice(11, 16))}
          </span>
          <span className="text-ink2">· {v.visitedByName}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusPill variant={v.outcome === 'interested' ? 'good' : 'neutral'} size="sm">
            {OUTCOME_LABEL[v.outcome]}
          </StatusPill>
          {v.flags.map((f) => (
            <StatusPill key={f} variant="warn" size="sm">
              {FLAG_META[f].label}
            </StatusPill>
          ))}
        </div>
        {v.note && <p className="text-ink2">{v.note}</p>}
        {v.flags.length > 0 && (
          <ul className="flex flex-col gap-0.5 text-xs text-ink2" aria-label="Flags">
            {v.flags.map((f) => (
              <li key={f}>
                <span className="font-semibold">{FLAG_META[f].label}:</span> {FLAG_META[f].explain}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-ink3">
          {v.consent.given ? `Photo with the consent of ${v.consent.parentName ?? 'the parent'}` : 'The parent did not agree to a photo'}
          {v.nextFollowUp ? ` · next follow-up ${formatDate(parseISODate(v.nextFollowUp))}` : ''}
        </p>
        {coords && v.lat !== null && v.lng !== null && (
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-ink2">
            <MapPin className="size-3.5 text-ink3" aria-hidden />
            <span className="tabular-nums">{coords}</span>
            <a href={mapsLink(v.lat, v.lng)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-sm font-semibold text-role hover:underline">
              Open in Google Maps
              <ExternalLink className="size-3" aria-hidden />
            </a>
          </p>
        )}
      </div>
    </article>
  )
}

/** The visit's photo, fetched as a short-lived link only when there is one. */
function VisitPhoto({ v }: { v: ApiVisit }) {
  const query = useVisitPhotoQuery(v.id, v.hasPhoto)
  const frame = 'flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-control bg-paper2 ring-1 ring-line ring-inset'
  if (!v.hasPhoto)
    return (
      <div className={frame} title={v.consent.given ? 'Photo deleted' : 'No photo: the parent did not agree'}>
        <ImageOff className="size-6 text-ink3" aria-hidden />
        <span className="sr-only">No photo</span>
      </div>
    )
  if (query.data)
    return (
      <a href={query.data.url} target="_blank" rel="noreferrer" className={frame}>
        <img src={query.data.url} alt={`Visit photo, ${v.visitedByName}`} className="size-full object-cover" loading="lazy" />
      </a>
    )
  return (
    <div className={frame} title={query.isError ? "The photo didn't load" : 'Loading the photo'}>
      <Camera className="size-6 text-ink3" aria-hidden />
      <span className="sr-only">{query.isError ? "The photo didn't load" : 'Loading the photo'}</span>
    </div>
  )
}
