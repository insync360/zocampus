// The audience text the screens choose ("All parents", "Class 10-A parents") as the API's exact audience
// (shared/circulars.ts CircularAudience), and the live recipient count and cost Compose shows while it is written.
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { audienceLabel, type CircularAudience, type CircularChannel, type CircularReach, type SchoolChannels } from '@shared/circulars'
import { useDataSource } from '@/data/source'
import { commsApi } from './api'

/**
 * The school's paid channels (API sessions; null while loading and in a mock session): Compose starts its WhatsApp and
 * SMS switches from them, before any audience is chosen.
 */
export function useSchoolChannels(): { channels: SchoolChannels | null; failed: boolean } {
  const source = useDataSource()
  const query = useQuery({ queryKey: ['comms', 'channels'], queryFn: () => commsApi.channels(), enabled: source === 'api' })
  return source === 'api' ? { channels: query.data ?? null, failed: query.isError } : { channels: null, failed: false }
}

/** "Class 10-A parents" → { kind: 'section', … }; null for text that names no audience the API knows (a custom list). */
export function audienceSpecOf(label: string): CircularAudience | null {
  if (label === 'All parents' || label === 'Whole school') return { kind: 'all_parents' }
  if (label === 'All staff') return { kind: 'all_staff' }
  const range = /^Classes (\d{1,2})[–-](\d{1,2}) parents$/.exec(label)
  if (range) return { kind: 'class_range', from: range[1]!, to: range[2]! }
  const section = /^Class ([A-Za-z0-9]{1,10})-([A-Za-z0-9]{1,10}) parents$/.exec(label)
  if (section) return { kind: 'section', className: section[1]!, sectionName: section[2]! }
  const cls = /^Class ([A-Za-z0-9]{1,10}) parents$/.exec(label)
  if (cls) return { kind: 'class', className: cls[1]! }
  return null
}

export { audienceLabel }

/**
 * The API's estimate for an audience (API sessions): who it reaches now and what its paid messages would bill. Null
 * while it loads, in a mock session, or with no audience chosen; `error` when the API refuses the audience (a route).
 */
export function useCircularEstimate(
  audience: CircularAudience | null,
  channels: CircularChannel[],
  title = '',
): { reach: CircularReach | null; error: unknown; loading: boolean } {
  const source = useDataSource()
  const enabled = source === 'api' && audience !== null
  // The title is part of each SMS (its length sets the segments), so the estimate follows it, a moment after typing.
  const [settledTitle, setSettledTitle] = useState(title.trim())
  useEffect(() => {
    const t = window.setTimeout(() => setSettledTitle(title.trim()), 600)
    return () => window.clearTimeout(t)
  }, [title])
  const query = useQuery({
    queryKey: ['comms', 'estimate', audience, [...channels].sort(), settledTitle],
    queryFn: () => commsApi.estimate({ audience: audience!, channels, ...(settledTitle ? { title: settledTitle } : {}) }),
    // While only the title changes, keep showing the figures; another audience or channels start blank.
    placeholderData: (previous, previousQuery) =>
      previousQuery && JSON.stringify(previousQuery.queryKey.slice(0, 4)) === JSON.stringify(['comms', 'estimate', audience, [...channels].sort()])
        ? previous
        : undefined,
    enabled,
    // The figures follow the audience as it is now; a few seconds is fresh enough while composing.
    staleTime: 10_000,
    retry: false,
  })
  return {
    reach: enabled ? (query.data ?? null) : null,
    error: enabled ? query.error : null,
    loading: enabled && (query.isPending || query.isPlaceholderData),
  }
}
