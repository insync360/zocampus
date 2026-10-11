// Privacy (Prompt 35; PRD CMP-1..CMP-3): consent, requests, exports, retention, and the platform's offboarding
// steps. The contract is shared/privacy.ts; the server is server/src/routes/privacy.ts, privacy-school.ts and
// platform-offboarding.ts.
import type {
  ConsentAnswers,
  ConsentOverview,
  ErasurePlan,
  GrievanceOfficer,
  MyPrivacy,
  OffboardingCounts,
  OffboardingView,
  PaperConsentInput,
  PrivacyRequest,
  PrivacySettings,
  RaiseRequestInput,
  RetentionRunResult,
  RetentionSchedule,
  SchoolExport,
} from '@shared/privacy'
import { api } from './api'

export interface SignedLink {
  url: string
  expiresAt: string
}

export const privacyApi = {
  // Everyone: the grievance officer (Help).
  contact: () => api.get<{ officer: GrievanceOfficer | null }>('/v1/privacy/contact'),
  // A parent's own.
  me: () => api.get<MyPrivacy>('/v1/privacy/me'),
  answer: (body: ConsentAnswers, idempotencyKey?: string) =>
    api.put<MyPrivacy>('/v1/privacy/me/consents', body, { idempotencyKey }),
  myRequests: () => api.get<{ requests: PrivacyRequest[] }>('/v1/privacy/me/requests'),
  raise: (body: RaiseRequestInput, idempotencyKey?: string) =>
    api.post<PrivacyRequest>('/v1/privacy/me/requests', body, { idempotencyKey }),
  withdraw: (id: string) => api.post<PrivacyRequest>(`/v1/privacy/me/requests/${id}/withdraw`, {}),
  myExportLink: (id: string, part = 0) => api.post<SignedLink>(`/v1/privacy/me/requests/${id}/export-link`, { part }),
  // The school's leaders.
  consents: (
    query: { q?: string; filter?: 'all' | 'waiting' | 'refused'; includeLeft?: 'true'; page?: number; pageSize?: number } = {},
  ) =>
    api.get<ConsentOverview>('/v1/privacy/consents', { query: { ...query } }),
  paperForm: (body: { fileName: string; contentType: string; sizeBytes: number }) =>
    api.post<{ uploadId: string; url: string; headers: Record<string, string> }>('/v1/privacy/paper-forms', body),
  recordPaper: (body: PaperConsentInput, idempotencyKey?: string) =>
    api.post<{ recorded: number }>('/v1/privacy/consents/paper', body, { idempotencyKey }),
  requests: (status?: 'open' | 'closed') =>
    api.get<{ requests: PrivacyRequest[] }>('/v1/privacy/requests', { query: { status } }),
  logRequest: (body: RaiseRequestInput & { guardianId: string }, idempotencyKey?: string) =>
    api.post<PrivacyRequest>('/v1/privacy/requests', body, { idempotencyKey }),
  decide: (id: string, body: { status: 'in_progress' | 'completed' | 'rejected'; response?: string }) =>
    api.patch<PrivacyRequest>(`/v1/privacy/requests/${id}`, body),
  prepareExport: (id: string) => api.post<PrivacyRequest>(`/v1/privacy/requests/${id}/export`, {}),
  requestExportLink: (id: string, part = 0) =>
    api.post<SignedLink>(`/v1/privacy/requests/${id}/export-link`, { part }),
  erasurePlan: (id: string) => api.get<ErasurePlan>(`/v1/privacy/requests/${id}/erasure`),
  reviewErasure: (id: string) => api.post<PrivacyRequest>(`/v1/privacy/requests/${id}/erasure/review`, {}),
  runErasure: (id: string, confirm: string, idempotencyKey?: string) =>
    api.post<PrivacyRequest>(`/v1/privacy/requests/${id}/erasure/run`, { confirm }, { idempotencyKey }),
  settings: () => api.get<PrivacySettings>('/v1/privacy/settings'),
  saveSettings: (body: PrivacySettings) => api.put<PrivacySettings>('/v1/privacy/settings', body),
  retention: () => api.get<RetentionSchedule>('/v1/privacy/retention'),
  saveRetention: (rules: { category: string; months: number | null; note?: string | null }[]) =>
    api.put<RetentionSchedule>('/v1/privacy/retention', { rules }),
  confirmRetention: (body: { category: string; months: number }, idempotencyKey?: string) =>
    api.post<RetentionSchedule>('/v1/privacy/retention/confirm', body, { idempotencyKey }),
  retentionPreview: () => api.get<RetentionRunResult>('/v1/privacy/retention/preview'),
  exports: () => api.get<{ exports: SchoolExport[] }>('/v1/privacy/exports'),
  startExport: (body: { scope: 'school' } | { scope: 'student'; studentId: string }, idempotencyKey?: string) =>
    api.post<{ id: string }>('/v1/privacy/exports', body, { idempotencyKey }),
  exportLink: (id: string, part = 0) => api.post<SignedLink>(`/v1/privacy/exports/${id}/link`, { part }),
}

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
