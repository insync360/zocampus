// Support tickets (Prompt 33, BILL-6). The contract is shared/support.ts; the servers are
// server/src/routes/support-tickets.ts (the school: Help) and server/src/routes/platform-tickets.ts (the platform
// console's queue). Plain fetch through src/lib/api.ts.
import type {
  PlatformTicketDto,
  PlatformTicketList,
  RaiseTicketRequest,
  TicketAttachmentInput,
  TicketAttachmentTicket,
  TicketAttachmentType,
  TicketDto,
  TicketList,
  TicketPriority,
  TicketStatus,
} from '@shared/support'
import { TICKET_ATTACHMENT_TYPES } from '@shared/support'
import { api, newIdempotencyKey } from './api'

export interface AttachmentLink {
  url: string
  expiresAt: string
}

export interface PlatformTicketQuery {
  status?: TicketStatus
  school?: string
  assignee?: string
  mine?: boolean
}

export const ticketsApi = {
  // ── The school (Help) ─────────────────────────────────────────────────────────────────────────────────────────────
  list: () => api.get<TicketList>('/v1/support/tickets'),
  get: (id: string) => api.get<TicketDto>(`/v1/support/tickets/${id}`),
  requestAttachment: (file: Omit<TicketAttachmentInput, 'uploadId'>) =>
    api.post<TicketAttachmentTicket>('/v1/support/tickets/attachments', file),
  raise: (body: RaiseTicketRequest, idempotencyKey?: string) =>
    api.post<TicketDto>('/v1/support/tickets', body, { idempotencyKey }),
  reply: (id: string, body: { body: string; attachment?: TicketAttachmentInput | null }, idempotencyKey?: string) =>
    api.post<TicketDto>(`/v1/support/tickets/${id}/messages`, body, { idempotencyKey }),
  close: (id: string, idempotencyKey?: string) =>
    api.post<TicketDto>(`/v1/support/tickets/${id}/close`, undefined, { idempotencyKey }),
  attachmentLink: (id: string, messageId: string) =>
    api.get<AttachmentLink>(`/v1/support/tickets/${id}/messages/${messageId}/attachment`),

  // ── The platform console (the queue) ──────────────────────────────────────────────────────────────────────────────
  queue: (query: PlatformTicketQuery = {}) =>
    api.get<PlatformTicketList>('/platform/support/tickets', {
      query: { status: query.status, school: query.school, assignee: query.assignee, mine: query.mine ? '1' : undefined },
    }),
  platformGet: (id: string) => api.get<PlatformTicketDto>(`/platform/support/tickets/${id}`),
  /** A reply the school sees, or (internal) a note it never does. */
  platformReply: (id: string, body: { body: string; internal?: boolean; status?: TicketStatus }, idempotencyKey?: string) =>
    api.post<PlatformTicketDto>(`/platform/support/tickets/${id}/messages`, body, { idempotencyKey }),
  platformUpdate: (
    id: string,
    body: { status?: TicketStatus; priority?: TicketPriority; assigneeId?: string | null },
    idempotencyKey?: string,
  ) => api.patch<PlatformTicketDto>(`/platform/support/tickets/${id}`, body, { idempotencyKey }),
  platformAttachmentLink: (id: string, messageId: string) =>
    api.get<AttachmentLink>(`/platform/support/tickets/${id}/messages/${messageId}/attachment`),
}

export class TicketUploadError extends Error {
  constructor(readonly status: number) {
    super(`upload failed (${status})`)
    this.name = 'TicketUploadError'
  }
}

/** PUTs the file straight to its signed link (no cookies, no CSRF: the link is the permission). */
export async function putTicketAttachment(
  ticket: TicketAttachmentTicket,
  file: Blob,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  const response = await fetchImpl(ticket.url, { method: ticket.method, headers: ticket.headers, body: file })
  if (!response.ok) throw new TicketUploadError(response.status)
}

/** The file's type as the API names it, or null when it isn't one a ticket takes. */
export function ticketFileType(file: File): TicketAttachmentType | null {
  const byName: Record<string, TicketAttachmentType> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }
  if ((TICKET_ATTACHMENT_TYPES as readonly string[]).includes(file.type)) return file.type as TicketAttachmentType
  return byName[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? null
}

// One upload per (form key, file): a retried send reuses it instead of uploading again.
const uploads = new Map<string, { file: File; attachment: TicketAttachmentInput }>()

async function uploaded(key: string, file: File): Promise<TicketAttachmentInput> {
  const known = uploads.get(key)
  if (known?.file === file) return known.attachment
  const contentType = ticketFileType(file)
  if (!contentType) throw new Error('unsupported file type')
  const described = { fileName: file.name.slice(-120), contentType, sizeBytes: file.size }
  const ticket = await ticketsApi.requestAttachment(described)
  await putTicketAttachment(ticket, file)
  const attachment = { ...described, uploadId: ticket.uploadId }
  uploads.set(key, { file, attachment })
  return attachment
}

/** Raises a ticket: uploads the file first if there is one. `key` is the form's (one per opening), so a retry raises once. */
export async function raiseTicket(input: Omit<RaiseTicketRequest, 'attachment'> & { file?: File | null }, key: string = newIdempotencyKey()): Promise<TicketDto> {
  const { file, ...body } = input
  const attachment = file ? await uploaded(key, file) : undefined
  const ticket = await ticketsApi.raise({ ...body, ...(attachment ? { attachment } : {}) }, key)
  uploads.delete(key)
  return ticket
}

/** Replies to a ticket, with an optional file. */
export async function replyToTicket(id: string, input: { body: string; file?: File | null }, key: string = newIdempotencyKey()): Promise<TicketDto> {
  const attachment = input.file ? await uploaded(key, input.file) : undefined
  const ticket = await ticketsApi.reply(id, { body: input.body, ...(attachment ? { attachment } : {}) }, key)
  uploads.delete(key)
  return ticket
}
