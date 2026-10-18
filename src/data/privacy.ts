// A parent's privacy state in the app (Prompt 35): the consent questions and answers, shared by the first sign-in
// gate, "My data" and the places consent switches something off (the photo gallery). One query, from the API, in a
// real parent session only; a demo (mock) session has no consent to ask about.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ConsentPurpose, MyPrivacy } from '@shared/privacy'
import { privacyApi } from '@/lib/privacyApi'
import { apiIdOf } from '@/data/people/read'
import { useSession } from '@/store'

export const MY_PRIVACY_KEY = ['privacy', 'me'] as const

/** Whether this session is a real parent's (not the demo switcher, not a support view). */
export function useIsRealParent(): boolean {
  return useSession((s) => s.source === 'server' && s.currentRole === 'parent' && !s.support)
}

export function useMyPrivacy() {
  const enabled = useIsRealParent()
  const userId = useSession((s) => s.currentUser?.id)
  return useQuery({ queryKey: [...MY_PRIVACY_KEY, userId], queryFn: privacyApi.me, enabled, staleTime: 60_000 })
}

/** Puts a fresh answer from the API into the cache, so every screen that reads it agrees at once. */
export function useSetMyPrivacy(): (next: MyPrivacy) => void {
  const client = useQueryClient()
  const userId = useSession((s) => s.currentUser?.id)
  return (next) => client.setQueryData([...MY_PRIVACY_KEY, userId], next)
}

/** The child's privacy entry. `childId` is the app's id or the API's (the app's ids for real children are mapped). */
export function useChildPrivacy(childId: string | undefined): MyPrivacy['children'][number] | undefined {
  const { data } = useMyPrivacy()
  if (!data || !childId) return undefined
  const apiId = apiIdOf(childId) ?? childId
  return data.children.find((c) => c.studentId === apiId)
}

/**
 * Whether an optional use about a child is on: the server's answer from EVERY parent's choice (shared/privacy.ts
 * childConsentEffect), the same as the office sees and the checks apply. In a demo session: always on.
 */
export function useChildConsent(childId: string | undefined, purpose: ConsentPurpose): 'on' | 'off' | 'unknown' {
  const real = useIsRealParent()
  const { data } = useMyPrivacy()
  const child = useChildPrivacy(childId)
  if (!real) return 'on'
  if (!data || !childId) return 'unknown'
  if (!data.purposes.includes(purpose)) return 'on'
  if (!child) return 'unknown'
  return child.effect[purpose]?.allowed ? 'on' : 'off'
}
