// Who is signed in (GET /v1/me): the name for the greeting, the school, and a parent's children.
import { useQuery } from '@tanstack/react-query'
import type { MeResponse } from '@shared/auth'
import { api } from '../api/client'

export const ME_QUERY_KEY = ['me'] as const

/** GET /v1/me, about the person and not a year, so it never carries X-Academic-Year. */
export function useMe() {
  return useQuery({
    queryKey: ME_QUERY_KEY,
    queryFn: () => api.get<MeResponse>('/v1/me', { currentYear: true }),
  })
}
