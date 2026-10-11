// Status and maintenance calls (Prompt 33, BILL-6). The contract is shared/support.ts; the servers are
// server/src/routes/status.ts (public), server/src/routes/notices.ts (a school's banners) and
// server/src/routes/platform-notices.ts (the platform console).
import type {
  CreateNoticeRequest,
  NoticeUpdateRequest,
  PlatformNoticeDto,
  PlatformNoticeList,
  PublicStatus,
  SchoolNotices,
} from '@shared/support'
import { api } from './api'

/** Where the public status page is: an outside one when configured (VITE_STATUS_PAGE_URL), else ours. */
export function statusPageUrl(): string {
  const configured = (import.meta.env.VITE_STATUS_PAGE_URL as string | undefined)?.trim()
  return configured || '/status'
}

/** Why the public status could not be read. */
export class StatusUnavailable extends Error {
  override name = 'StatusUnavailable'
  constructor(
    readonly reason: 'busy' | 'down',
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(reason)
  }
}

/**
 * GET /api/status, for anyone. A plain fetch on purpose: no school header, no idempotency key, nothing that says who
 * is asking. Throws StatusUnavailable ('busy' on 429, 'down' for anything else).
 */
export async function publicStatus(fetchImpl: typeof fetch = globalThis.fetch): Promise<PublicStatus> {
  let response: Response
  try {
    response = await fetchImpl('/api/status', { headers: { accept: 'application/json' }, credentials: 'omit' })
  } catch {
    throw new StatusUnavailable('down')
  }
  if (response.status === 429) {
    const after = Number(response.headers.get('retry-after'))
    throw new StatusUnavailable('busy', Number.isFinite(after) && after > 0 ? after : null)
  }
  if (!response.ok) throw new StatusUnavailable('down')
  try {
    return (await response.json()) as PublicStatus
  } catch {
    throw new StatusUnavailable('down')
  }
}

export const noticeKeys = {
  all: ['notices'] as const,
  school: ['notices', 'school'] as const,
}

export const noticesApi = {
  /** The banners for the signed-in person's school. */
  school: () => api.get<SchoolNotices>('/v1/notices'),
  // ── The platform console ──────────────────────────────────────────────────────────────────────────────────────────
  list: () => api.get<PlatformNoticeList>('/platform/support/notices'),
  /** The owner only. Pass the form's key so a retry posts once. */
  create: (body: CreateNoticeRequest, idempotencyKey?: string) =>
    api.post<PlatformNoticeDto>('/platform/support/notices', body, { idempotencyKey }),
  /** The owner only: a new status with what to tell people. */
  update: (id: string, body: NoticeUpdateRequest, idempotencyKey?: string) =>
    api.post<PlatformNoticeDto>(`/platform/support/notices/${id}/updates`, body, { idempotencyKey }),
}
