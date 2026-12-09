// Moved from src/lib/privacyApi.ts (native app Phase 1) as a factory, so the app builds it on its own client.
// Privacy (Prompt 35; PRD CMP-1..CMP-3): consent, requests, exports, retention, and the platform's offboarding
// steps. The contract is shared/privacy.ts; the server is server/src/routes/privacy.ts, privacy-school.ts and
// platform-offboarding.ts.
import type {
  ConsentAnswers,
  ConsentOverview,
  ErasurePlan,
  GrievanceOfficer,
  MyPrivacy,
  PaperConsentInput,
  PrivacyRequest,
  PrivacySettings,
  RaiseRequestInput,
  RetentionRunResult,
  RetentionSchedule,
  SchoolExport,
} from '../../privacy'
import type { EndpointClient } from './client'

export interface SignedLink {
  url: string
  expiresAt: string
}

export function createPrivacyApi(client: EndpointClient) {
  return {
    // Everyone: the grievance officer (Help).
    contact: () => client.get<{ officer: GrievanceOfficer | null }>('/v1/privacy/contact'),
    // A parent's own.
    me: () => client.get<MyPrivacy>('/v1/privacy/me'),
    answer: (body: ConsentAnswers, idempotencyKey?: string) =>
      client.put<MyPrivacy>('/v1/privacy/me/consents', body, { idempotencyKey }),
    myRequests: () => client.get<{ requests: PrivacyRequest[] }>('/v1/privacy/me/requests'),
    raise: (body: RaiseRequestInput, idempotencyKey?: string) =>
      client.post<PrivacyRequest>('/v1/privacy/me/requests', body, { idempotencyKey }),
    withdraw: (id: string) => client.post<PrivacyRequest>(`/v1/privacy/me/requests/${id}/withdraw`, {}),
    myExportLink: (id: string, part = 0) =>
      client.post<SignedLink>(`/v1/privacy/me/requests/${id}/export-link`, { part }),
    // The school's leaders.
    consents: (
      query: {
        q?: string
        filter?: 'all' | 'waiting' | 'refused'
        includeLeft?: 'true'
        page?: number
        pageSize?: number
      } = {},
    ) => client.get<ConsentOverview>('/v1/privacy/consents', { query: { ...query } }),
    paperForm: (body: { fileName: string; contentType: string; sizeBytes: number }) =>
      client.post<{ uploadId: string; url: string; headers: Record<string, string> }>('/v1/privacy/paper-forms', body),
    recordPaper: (body: PaperConsentInput, idempotencyKey?: string) =>
      client.post<{ recorded: number }>('/v1/privacy/consents/paper', body, { idempotencyKey }),
    requests: (status?: 'open' | 'closed') =>
      client.get<{ requests: PrivacyRequest[] }>('/v1/privacy/requests', { query: { status } }),
    logRequest: (body: RaiseRequestInput & { guardianId: string }, idempotencyKey?: string) =>
      client.post<PrivacyRequest>('/v1/privacy/requests', body, { idempotencyKey }),
    decide: (id: string, body: { status: 'in_progress' | 'completed' | 'rejected'; response?: string }) =>
      client.patch<PrivacyRequest>(`/v1/privacy/requests/${id}`, body),
    prepareExport: (id: string) => client.post<PrivacyRequest>(`/v1/privacy/requests/${id}/export`, {}),
    requestExportLink: (id: string, part = 0) =>
      client.post<SignedLink>(`/v1/privacy/requests/${id}/export-link`, { part }),
    erasurePlan: (id: string) => client.get<ErasurePlan>(`/v1/privacy/requests/${id}/erasure`),
    reviewErasure: (id: string) => client.post<PrivacyRequest>(`/v1/privacy/requests/${id}/erasure/review`, {}),
    runErasure: (id: string, confirm: string, idempotencyKey?: string) =>
      client.post<PrivacyRequest>(`/v1/privacy/requests/${id}/erasure/run`, { confirm }, { idempotencyKey }),
    settings: () => client.get<PrivacySettings>('/v1/privacy/settings'),
    saveSettings: (body: PrivacySettings) => client.put<PrivacySettings>('/v1/privacy/settings', body),
    retention: () => client.get<RetentionSchedule>('/v1/privacy/retention'),
    saveRetention: (rules: { category: string; months: number | null; note?: string | null }[]) =>
      client.put<RetentionSchedule>('/v1/privacy/retention', { rules }),
    confirmRetention: (body: { category: string; months: number }, idempotencyKey?: string) =>
      client.post<RetentionSchedule>('/v1/privacy/retention/confirm', body, { idempotencyKey }),
    retentionPreview: () => client.get<RetentionRunResult>('/v1/privacy/retention/preview'),
    exports: () => client.get<{ exports: SchoolExport[] }>('/v1/privacy/exports'),
    startExport: (body: { scope: 'school' } | { scope: 'student'; studentId: string }, idempotencyKey?: string) =>
      client.post<{ id: string }>('/v1/privacy/exports', body, { idempotencyKey }),
    exportLink: (id: string, part = 0) => client.post<SignedLink>(`/v1/privacy/exports/${id}/link`, { part }),
  }
}

export type PrivacyApi = ReturnType<typeof createPrivacyApi>
