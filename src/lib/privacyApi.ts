// Privacy (Prompt 35; PRD CMP-1..CMP-3). The calls now live in shared/api/endpoints/privacy.ts as createPrivacyApi
// (used by the web and the native app); this file keeps the web's privacyApi on the browser client, and the platform
// console's offboarding steps.
import type { OffboardingCounts, OffboardingView } from '@shared/privacy'
import { createPrivacyApi, type SignedLink } from '@shared/api/endpoints/privacy'
import { api } from './api'

export type { SignedLink } from '@shared/api/endpoints/privacy'

export const privacyApi = createPrivacyApi(api)

/** The platform console's offboarding steps for one school. */
export const offboardingApi = {
  view: (schoolId: string) => api.get<OffboardingView>(`/platform/schools/${schoolId}/offboarding`),
  startExport: (schoolId: string) => api.post<OffboardingView>(`/platform/schools/${schoolId}/offboarding/export`, {}),
  exportLink: (schoolId: string, part: number) =>
    api.post<SignedLink>(`/platform/schools/${schoolId}/offboarding/export-link`, { part }),
  schedule: (schoolId: string, body: { deleteOn: string; note: string }) =>
    api.put<OffboardingView>(`/platform/schools/${schoolId}/offboarding/schedule`, body),
  dryRun: (schoolId: string) =>
    api.post<OffboardingCounts & { at: string }>(`/platform/schools/${schoolId}/offboarding/dry-run`, {}),
  deleteData: (schoolId: string, confirm: string, idempotencyKey?: string) =>
    api.post<OffboardingView>(`/platform/schools/${schoolId}/offboarding/delete`, { confirm }, { idempotencyKey }),
}
