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
  AdminInviteLinkResponse,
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
import type {
  BillingMonth,
  CreditNoteRequest,
  CreditNoteView,
  InvoiceDraftView,
  InvoiceList,
  InvoiceNoticeKind,
  InvoiceView,
  IssueInvoiceRequest,
  RecordPaymentRequest,
  SchoolBillingProfile,
  SchoolBillingUpdate,
  SupplierSettings,
  SupplierSettingsView,
} from '@shared/billing'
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
  /** "Copy link": nothing is sent; the one-time link comes back this once (a fresh key per click: no replay keeps it). */
  copyAdminInviteLink: (id: string, body: AdminInviteRequest, idempotencyKey?: string) =>
    api.post<AdminInviteLinkResponse>(`/platform/schools/${id}/admin-invite/link`, body, { idempotencyKey }),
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

// Billing and GST invoices (Prompt 32). The contract is shared/billing.ts; the server is
// server/src/routes/platform-billing.ts.
export const billingApi = {
  settings: () => api.get<SupplierSettingsView>('/platform/billing/settings'),
  saveSettings: (body: SupplierSettings) => api.put<SupplierSettingsView>('/platform/billing/settings', body),
  school: (id: string) => api.get<SchoolBillingProfile>(`/platform/billing/schools/${id}`),
  saveSchool: (id: string, body: SchoolBillingUpdate) =>
    api.put<SchoolBillingProfile>(`/platform/billing/schools/${id}`, body),
  month: (month?: string) => api.get<BillingMonth>('/platform/billing/month', { query: { month } }),
  prepareDrafts: (month: string) => api.post<BillingMonth>('/platform/billing/drafts', { month }),
  draft: (schoolId: string, month: string) =>
    api.get<InvoiceDraftView>(`/platform/billing/drafts/${schoolId}/${month}`),
  issue: (body: IssueInvoiceRequest) => api.post<InvoiceView>('/platform/billing/invoices', body),
  invoices: (query: { filter?: 'all' | 'outstanding' | 'overdue' | 'paid'; school?: string; page?: number; pageSize?: number } = {}) =>
    api.get<InvoiceList>('/platform/billing/invoices', { query: { ...query } }),
  invoice: (id: string) => api.get<InvoiceView>(`/platform/billing/invoices/${id}`),
  // A payment and a credit note keep their Idempotency-Key on the record: the form reuses one key for its retries.
  recordPayment: (id: string, body: RecordPaymentRequest, idempotencyKey: string) =>
    api.post<InvoiceView>(`/platform/billing/invoices/${id}/payments`, body, { idempotencyKey }),
  reversePayment: (paymentId: string, reason: string) =>
    api.post<InvoiceView>(`/platform/billing/payments/${paymentId}/reversal`, { reason }),
  creditNote: (id: string, body: CreditNoteRequest, idempotencyKey: string) =>
    api.post<InvoiceView>(`/platform/billing/invoices/${id}/credit-notes`, body, { idempotencyKey }),
  creditNoteView: (id: string) => api.get<CreditNoteView>(`/platform/billing/credit-notes/${id}`),
  sendNotice: (id: string, kind: InvoiceNoticeKind) =>
    api.post<InvoiceView>(`/platform/billing/invoices/${id}/notices`, { kind }),
  suspendSchool: (id: string, confirm: string, contactConfirmed: boolean) =>
    api.post<InvoiceView>(`/platform/billing/invoices/${id}/suspend-school`, { confirm, contactConfirmed }),
}
