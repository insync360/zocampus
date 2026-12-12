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

export interface StaffInviteLinkInput {
  staffId: string
  roles: SchoolRole[]
  /** What they sign in with: the record's phone or email. Left out, the server takes the phone (else the email). */
  channel?: 'phone' | 'email'
}

/** The one-time link, returned once by POST /v1/auth/invites/link; never stored, cached or sent anywhere by us. */
export interface StaffInviteLink {
  inviteId: string
  expiresAt: string
  link: string
  /** The staff member's name, as the server has it. */
  name: string
  /** What they sign in with: the record's phone, or its email when there is no phone. */
  channel: 'phone' | 'email'
}

/**
 * "Copy invite link": the same invite with nothing sent; the office shares the link itself (WhatsApp). A fresh
 * Idempotency-Key per click: the server keeps no body for a replay, and copying again issues a new link (the old one
 * stops working).
 */
export function copyStaffInviteLink(input: StaffInviteLinkInput, idempotencyKey: string, client: ApiClient = api): Promise<StaffInviteLink> {
  return client.post<StaffInviteLink>('/v1/auth/invites/link', input, { idempotencyKey })
}
