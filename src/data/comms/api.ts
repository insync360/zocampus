// Calls for Prompt 22's API: circulars (compose, estimate, send, schedule, stats, resend, inbox, read), message
// templates and the school calendar. The contract is shared/circulars.ts; the server is server/src/routes/circulars.ts
// and calendar.ts. Writes carry an Idempotency-Key and the CSRF header (src/lib/api.ts).
import type {
  ApiCalendarEntry,
  ApiCircular,
  ApiCircularRecipient,
  ApiMessageTemplate,
  AttachmentUploadTicket,
  CalendarEventBody,
  CircularAttachmentType,
  CircularAudience,
  CircularChannel,
  CircularCreateBody,
  CircularReach,
  InboxPage,
  SchoolChannels,
  TemplateUpdateBody,
} from '@shared/circulars'
import type { CircularDraft, CircularDraftRequest } from '@shared/circular-draft'
import { api, type ApiClient } from '@/lib/api'

export function createCommsApi(client: ApiClient = api) {
  return {
    channels: () => client.get<SchoolChannels>('/v1/circulars/channels'),
    estimate: (body: { audience: CircularAudience; channels: CircularChannel[]; title?: string }) =>
      client.post<CircularReach>('/v1/circulars/estimate', body),
    draft: (body: CircularDraftRequest) => client.post<CircularDraft>('/v1/circulars/draft', body),
    requestAttachment: (body: { fileName: string; contentType: CircularAttachmentType; sizeBytes: number }, idempotencyKey?: string) =>
      client.post<AttachmentUploadTicket>('/v1/circulars/attachments', body, { idempotencyKey }),
    create: (body: CircularCreateBody, idempotencyKey?: string) => client.post<ApiCircular>('/v1/circulars', body, { idempotencyKey }),
    list: () => client.get<ApiCircular[]>('/v1/circulars'),
    get: (id: string) => client.get<ApiCircular>(`/v1/circulars/${id}`),
    recipients: (id: string) => client.get<ApiCircularRecipient[]>(`/v1/circulars/${id}/recipients`),
    sendNow: (id: string, idempotencyKey?: string) => client.post<ApiCircular>(`/v1/circulars/${id}/send-now`, {}, { idempotencyKey }),
    cancel: (id: string, idempotencyKey?: string) => client.post<{ id: string; status: 'cancelled' }>(`/v1/circulars/${id}/cancel`, {}, { idempotencyKey }),
    resend: (id: string, idempotencyKey?: string) =>
      client.post<{ id: string; resent: number; unreachable: number }>(`/v1/circulars/${id}/resend`, {}, { idempotencyKey }),
    inbox: () => client.get<InboxPage>('/v1/circulars/inbox'),
    markRead: (id: string, idempotencyKey?: string) => client.post<{ id: string; readAt: string }>(`/v1/circulars/${id}/read`, {}, { idempotencyKey }),
    attachmentLink: (id: string) => client.get<{ url: string; expiresAt: string }>(`/v1/circulars/${id}/attachment`),
    templates: () => client.get<ApiMessageTemplate[]>('/v1/templates'),
    saveTemplate: (key: string, body: TemplateUpdateBody, idempotencyKey?: string) =>
      client.put<ApiMessageTemplate>(`/v1/templates/${encodeURIComponent(key)}`, body, { idempotencyKey }),
    calendar: (from: string, to: string) => client.get<ApiCalendarEntry[]>('/v1/calendar', { query: { from, to } }),
    addCalendarEvent: (body: CalendarEventBody, idempotencyKey?: string) =>
      client.post<{ entry: ApiCalendarEntry; circularId: string | null }>('/v1/calendar/events', body, { idempotencyKey }),
  }
}

export type CommsApi = ReturnType<typeof createCommsApi>

export const commsApi: CommsApi = createCommsApi()

/** PUTs an attachment to its upload ticket's signed URL (S3, or the local store in development). */
export async function putAttachment(ticket: AttachmentUploadTicket, file: Blob, fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  const response = await fetchImpl(ticket.url, { method: ticket.method, headers: ticket.headers, body: file })
  if (!response.ok) throw new Error(`The attachment could not be uploaded (${response.status}).`)
}
