// The school's academic years (Prompt 34). The contract is shared/rollover.ts; the server is
// server/src/routes/rollover.ts. The list is about the school, not one of its years, so it never carries
// X-Academic-Year (a stored label the school doesn't have would otherwise turn the list itself into a 404).
import type { ApiAcademicYears } from '@shared/rollover'
import { api, type ApiClient } from '@/lib/api'

export function createYearsApi(client: ApiClient = api) {
  return {
    list: () => client.get<ApiAcademicYears>('/v1/academic-years', { currentYear: true }),
  }
}

export type YearsApi = ReturnType<typeof createYearsApi>

export const yearsApi: YearsApi = createYearsApi()
