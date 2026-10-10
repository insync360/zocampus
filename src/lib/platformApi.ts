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
import type { HandoverItem, HandoverItemRequest, HandoverView } from '@shared/handover'
import type { MessageLogPage, MessageStatus, TestMessageResult } from '@shared/uat'
import type { InfraCostRequest, UsageReport, UsageSchoolDetail } from '@shared/usage'
import { api } from './api'

/** POST .../training-sandbox (Prompt 11). */
export interface SandboxCreated {
  sandboxId: string
  subdomain: string
  created: boolean
  people: { staff: number; students: number; guardians: number }
}

export interface SandboxReset {
  sandboxId: string
  deleted: Record<string, number>
  loaded: { staff: number; students: number; guardians: number }
}

export interface DemoResetResult {
  schoolId: string
  deleted: Record<string, number>
  counts: Record<string, number>
  relinkedPeople: number
}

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
  // UAT, the go-live checklist, training sandboxes and the demo reset (Prompt 11).
  testMessage: (id: string, text?: string) =>
    api.post<TestMessageResult>(`/platform/schools/${id}/test-message`, text ? { text } : {}),
  messages: (id: string, query: { status?: MessageStatus; batch?: string; limit?: number; cursor?: string } = {}) =>
    api.get<MessageLogPage>(`/platform/schools/${id}/messages`, { query: { ...query } }),
  setHandoverItem: (id: string, item: HandoverItem, body: HandoverItemRequest) =>
    api.put<HandoverView>(`/platform/schools/${id}/handover/items/${item}`, body),
  createSandbox: (id: string, sandboxId: string) =>
    api.post<SandboxCreated>(`/platform/schools/${id}/training-sandbox`, { sandboxId }),
  resetSandbox: (sandboxId: string) =>
    api.post<SandboxReset>(`/platform/schools/${sandboxId}/training-sandbox/reset`, {}),
  resetDemo: (id: string) => api.post<DemoResetResult>(`/platform/schools/${id}/demo-reset`, {}),
  // Usage, cost and margin per school (Prompt 31).
  usage: (month?: string) => api.get<UsageReport>('/platform/usage', { query: { month } }),
  usageSchool: (id: string, month: string) =>
    api.get<UsageSchoolDetail>(`/platform/usage/schools/${id}`, { query: { month } }),
  recordUsage: (month: string) => api.post<UsageReport>('/platform/usage/refresh', { month }),
  setInfraCost: (body: InfraCostRequest) => api.put<UsageReport>('/platform/usage/costs', body),
  closeUsageMonth: (month: string, confirm: string, acceptedWarnings: string[]) =>
    api.post<UsageReport>('/platform/usage/close', { month, confirm, acceptedWarnings }),
}
