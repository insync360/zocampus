// A parent's privacy state in the app (Prompt 35): the consent questions and answers, shared by the first sign-in
// gate, "My data" and the places consent switches something off (the photo gallery). One query, from the API, in a
// real parent session only; a demo (mock) session has no consent to ask about.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ConsentPurpose, MyPrivacy } from '@shared/privacy'
import { privacyApi } from '@/lib/privacyApi'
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

/**
 * Whether an optional use about a child is on for THIS parent's own answer. (Another guardian's "no" also stops it;
 * the server decides that. Here the parent sees the effect of their own choice.) In a demo session: always on.
 */
export function useChildConsent(studentId: string | undefined, purpose: ConsentPurpose): 'on' | 'off' | 'unknown' {
  const real = useIsRealParent()
  const { data } = useMyPrivacy()
  if (!real) return 'on'
  if (!data || !studentId) return 'unknown'
  if (!data.purposes.includes(purpose)) return 'on'
  const state = data.children.find((c) => c.studentId === studentId)?.consents[purpose]
  return state?.decision === 'granted' ? 'on' : 'off'
}
