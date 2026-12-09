// Moved from src/data/threads/api.ts (native app Phase 1): the web and the app call the API through the same factories.
// Calls for Prompt 23's API: parent ↔ teacher messages, parent queries and PTM booking. The contract is
// shared/threads.ts; the server is server/src/routes/threads.ts, queries.ts and ptm.ts. Writes carry an Idempotency-Key
// and the CSRF header (shared/api/client.ts).
import type {
  ApiFamilyPtm,
  ApiParentQuery,
  ApiPtm,
  ApiThread,
  BookPtmBody,
  CreatePtmBody,
  NewThreadMessageBody,
  PtmInvitesResult,
  QueryUpdateBody,
  RaiseQueryBody,
  ThreadsPage,
} from '../../threads'
import type { EndpointClient } from './client'

export function createThreadsApi(client: EndpointClient) {
  return {
    threads: () => client.get<ThreadsPage>('/v1/threads'),
    startMessage: (body: NewThreadMessageBody, idempotencyKey?: string) =>
      client.post<ApiThread>('/v1/threads/messages', body, { idempotencyKey }),
    sendMessage: (threadId: string, text: string, idempotencyKey?: string) =>
      client.post<ApiThread>(`/v1/threads/${threadId}/messages`, { text }, { idempotencyKey }),
    markThreadRead: (threadId: string, idempotencyKey?: string) =>
      client.post<{ id: string; unread: number }>(`/v1/threads/${threadId}/read`, {}, { idempotencyKey }),
    queries: () => client.get<ApiParentQuery[]>('/v1/queries'),
    raiseQuery: (body: RaiseQueryBody, idempotencyKey?: string) =>
      client.post<ApiParentQuery>('/v1/queries', body, { idempotencyKey }),
    addQueryMessage: (id: string, text: string, idempotencyKey?: string) =>
      client.post<ApiParentQuery>(`/v1/queries/${id}/messages`, { text }, { idempotencyKey }),
    replyAsSchool: (id: string, text: string, idempotencyKey?: string) =>
      client.post<ApiParentQuery>(`/v1/queries/${id}/replies`, { text }, { idempotencyKey }),
    updateQuery: (id: string, body: QueryUpdateBody, idempotencyKey?: string) =>
      client.patch<ApiParentQuery>(`/v1/queries/${id}`, body, { idempotencyKey }),
    ptms: () => client.get<ApiPtm[]>('/v1/ptm'),
    familyPtms: () => client.get<ApiFamilyPtm[]>('/v1/ptm/family'),
    createPtm: (body: CreatePtmBody, idempotencyKey?: string) =>
      client.post<ApiPtm>('/v1/ptm', body, { idempotencyKey }),
    sendInvites: (eventId: string, resend: boolean, idempotencyKey?: string) =>
      client.post<PtmInvitesResult>(`/v1/ptm/${eventId}/invites`, resend ? { resend: true } : {}, { idempotencyKey }),
    book: (eventId: string, body: BookPtmBody, idempotencyKey?: string) =>
      client.post<ApiFamilyPtm>(`/v1/ptm/${eventId}/bookings`, body, { idempotencyKey }),
  }
}

export type ThreadsApi = ReturnType<typeof createThreadsApi>
