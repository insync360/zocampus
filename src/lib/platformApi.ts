// The platform console's calls (Prompt 7). The contract is shared/platform.ts; the server is
// server/src/routes/platform.ts. Plain fetch through src/lib/api.ts, like the sign-in and settings screens.
import type { LifecycleState } from '@shared/lifecycle'
import type {
  PlatformAuditPage,
  PlatformSchoolDetail,
  PlatformSchoolList,
  TransitionRequest,
  TransitionResponse,
} from '@shared/platform'
import type {
  AdminInviteRequest,
  AdminInviteResponse,
  OnboardSchoolRequest,
  OnboardSchoolResponse,
  PlatformSchoolSettingsUpdate,
  PlatformSchoolSettingsView,
  SubdomainAvailability,
} from '@shared/onboarding'
import { api } from './api'

export interface SchoolListQuery {
  q?: string
  state?: LifecycleState
  page?: number
  pageSize?: number
}

export interface PlatformAuditQuery {
  school?: string
  action?: string
  realm?: 'school' | 'platform'
  from?: string
  to?: string
  limit?: number
  cursor?: string
}

export const platformApi = {
  schools: (query: SchoolListQuery = {}) => api.get<PlatformSchoolList>('/platform/schools', { query: { ...query } }),
  school: (id: string) => api.get<PlatformSchoolDetail>(`/platform/schools/${id}`),
  transition: (id: string, body: TransitionRequest) =>
    api.post<TransitionResponse>(`/platform/schools/${id}/transitions`, body),
  audit: (query: PlatformAuditQuery = {}) => api.get<PlatformAuditPage>('/platform/audit', { query: { ...query } }),
  // Onboarding and per-school settings (Prompt 8).
  subdomainAvailability: (name: string, signal?: AbortSignal) =>
    api.get<SubdomainAvailability>('/platform/subdomain-availability', { query: { name }, signal }),
  onboard: (body: OnboardSchoolRequest, idempotencyKey?: string) =>
    api.post<OnboardSchoolResponse>('/platform/schools', body, { idempotencyKey }),
  inviteAdmin: (id: string, body: AdminInviteRequest) =>
    api.post<AdminInviteResponse>(`/platform/schools/${id}/admin-invite`, body),
  settings: (id: string) => api.get<PlatformSchoolSettingsView>(`/platform/schools/${id}/settings`),
  saveSettings: (id: string, body: PlatformSchoolSettingsUpdate) =>
    api.put<PlatformSchoolSettingsView>(`/platform/schools/${id}/settings`, body),
}
