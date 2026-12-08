// Staff sign-in invites from the staff profile (native app Phase 4, lane W review M6): POST /v1/auth/invites, as the
// server's route takes it (server/src/routes/auth.ts). The server decides which roles the inviter may give
// (server/src/auth/invites.ts GRANTABLE); the staff card's role list is only a hint and must follow it.
import type { SchoolRole } from '@shared/auth'
import { api, type ApiClient } from '@/lib/api'

export interface StaffInviteInput {
  staffId: string
  roles: SchoolRole[]
  /** Where the link goes: the staff record's own phone (SMS) or email. */
  channel: 'phone' | 'email'
}

export interface StaffInviteResult {
  inviteId: string
  expiresAt: string
}

/** Sends a sign-in invite; one Idempotency-Key per opening of the form. */
export function sendStaffInvite(input: StaffInviteInput, idempotencyKey: string, client: ApiClient = api): Promise<StaffInviteResult> {
  return client.post<StaffInviteResult>('/v1/auth/invites', input, { idempotencyKey })
}
