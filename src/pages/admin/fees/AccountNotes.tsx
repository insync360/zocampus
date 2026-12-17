import { StickyNote } from 'lucide-react'
import { formatDate } from '@/lib/format'
import type { FeeAccount } from '@/mock/types'

/**
 * The office's notes on a fee account (Hostel: "Moved to a cheaper room: consider a concession"), for the counter. The
 * API sends them only to school-wide readers; parent screens never show them.
 */
export function AccountNotes({ notes }: { notes: FeeAccount['notes'] }) {
  if (!notes?.length) return null
  return (
    <section aria-labelledby="account-notes-h">
      <h3 id="account-notes-h" className="mb-1.5 text-xs font-bold tracking-wide text-ink3 uppercase">
        Notes for the office
      </h3>
      <ul className="divide-y divide-line rounded-control border border-line">
        {notes.map((n, i) => (
          <li key={`${i}-${n.createdAt}`} className="flex gap-2.5 px-3 py-2 text-sm">
            <StickyNote className="mt-0.5 size-4 shrink-0 text-ink3" aria-hidden />
            <span className="min-w-0">
              <span className="block text-ink">{n.body}</span>
              <span className="block text-xs text-ink3">
                {n.createdByName} · {formatDate(new Date(n.createdAt), { year: true })}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
