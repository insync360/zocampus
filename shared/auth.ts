// Sign-in types and rules shared by the app and the API (Prompt 5).
import type { MyPermissions } from './permissions'
import type { SupportViewInfo } from './support'

/** Roles a person can hold in a school. One person can hold several (user_roles). */
export const SCHOOL_ROLES = [
  'parent',
  'teacher',
  'principal',
  'staff',
  'admin',
  'accountant',
  'front_office',
  'counsellor',
  // Admissions field visits (native app Phase 4): a field executive. An app role (shared/app-auth.ts), scope 'self',
  // no console menus; on the website it is sent to the app.
  'sales_executive',
  // Hostel (Dec 2026): the warden takes the night roll call in the app, in the buildings listed against them
  // (hostel_wardens). An app role (shared/app-auth.ts), scope 'own_hostel', no console menus.
  'warden',
] as const
export type SchoolRole = (typeof SCHOOL_ROLES)[number]

/** What a role reaches; Prompt 6's can() reads it. */
export const ROLE_SCOPES = ['school', 'own_sections', 'own_children', 'self', 'own_hostel'] as const
export type RoleScope = (typeof ROLE_SCOPES)[number]

export const DEFAULT_SCOPE: Record<SchoolRole, RoleScope> = {
  parent: 'own_children',
  teacher: 'own_sections',
  principal: 'school',
  staff: 'self',
  admin: 'school',
  accountant: 'school',
  front_office: 'school',
  counsellor: 'school',
  sales_executive: 'self',
  warden: 'own_hostel',
}

/** Roles a school can require an authenticator code for (AUTH-4). */
export const TOTP_ELIGIBLE_ROLES: readonly SchoolRole[] = ['admin', 'accountant']

/** The role a person lands in after signing in with a password, when they hold several. */
export const ROLE_PRIORITY: readonly SchoolRole[] = [
  'principal',
  'admin',
  'accountant',
  'front_office',
  'counsellor',
  'teacher',
  'staff',
  'sales_executive',
  'warden',
  'parent',
]

export function isSchoolRole(value: unknown): value is SchoolRole {
  return typeof value === 'string' && (SCHOOL_ROLES as readonly string[]).includes(value)
}

export type SignInMethod = 'otp' | 'password'

/**
 * The roles a sign-in method opens. A code proves the phone only, so it never unlocks a staff role. A password never
 * opens the parent side ("parent side by code only", owner, 9 Dec 2026): a person who is staff and a parent uses the
 * password for staff and the phone code for the parent side, so a password set on someone's account (a copied invite
 * link, say) can't reach that family's children anywhere.
 */
export function rolesAllowedFor(method: SignInMethod, held: readonly SchoolRole[]): SchoolRole[] {
  return method === 'otp' ? held.filter((r) => r === 'parent') : held.filter((r) => r !== 'parent')
}

export const OTP_LENGTH = 6
export const OTP_TTL_SECONDS = 5 * 60
/** How long the sign-in screen waits before offering "Resend code". */
export const OTP_RESEND_SECONDS = 30

/** GET /api/v1/auth/school */
export interface SchoolContext {
  school: { name: string; subdomain: string } | null
}

/** GET /api/v1/me */
export interface MeResponse {
  user: { id: string; name: string; phone: string | null; email: string | null }
  school: { name: string; subdomain: string }
  roles: { role: SchoolRole; scope: RoleScope }[]
  activeRole: SchoolRole
  /** The staff record this person is, in this school (none for parents). */
  staff: { id: string; employeeId: string; name: string; designation: string | null } | null
  /** Parents: every child linked to a guardian row with this person's phone (AUTH-2). */
  children: { id: string; admissionNo: string; name: string }[]
  /** The active role's permissions here (Prompt 6): the app hides what can() refuses; the API enforces it. */
  permissions: MyPermissions
  session: { method: SignInMethod; expiresAt: string; idleExpiresAt: string }
  /** The server's date in India (YYYY-MM-DD), so a real school's dated records don't trust the device's clock (absent from an older server). */
  today?: string
  /** The server's clock (ISO instant) when it answered: a real school's day follows it (absent from an older server). */
  now?: string
  /**
   * Admissions field visits (Phase 4): true when this person may record visits here (a sales executive, or staff with
   * the "Admissions visits" switch on) and the school has Admissions on. The app shows its Admissions tab on it.
   * Always sent by a current server (absent from an older one: treat as false).
   */
  admissionsField?: boolean
  /**
   * Hostel: the buildings this person is warden of (hostel_wardens, by their staff id). Present, and non-empty, only
   * for a warden or a member of staff listed as one; the app shows its Hostel tab on it.
   */
  hostelBuildingIds?: string[]
  /**
   * Present only in a support view (Prompt 33): a platform team member is looking at this school, read-only. `user`
   * is then that team member, not anyone at the school.
   */
  support?: SupportViewInfo
}

/** Results of the sign-in steps. */
export type SignInResult =
  | { status: 'signed_in'; activeRole: SchoolRole }
  | { status: 'totp_required' }
  | { status: 'totp_setup_required' }
  | { status: 'choose_school'; ticket: string; schools: { name: string; subdomain: string }[] }

/**
 * POST /auth/invites/accept. `code_required`: a copied invite link (Dec 2026) whose address already has an account
 * with no password; a 6-digit code went to that address (sentTo, masked), and the same request with `code` finishes.
 */
export type InviteAcceptResult = SignInResult | { status: 'code_required'; channel: 'phone' | 'email'; sentTo: string }

export interface PlatformMeResponse {
  user: { id: string; name: string; email: string; role: 'owner' | 'support' }
  session: { expiresAt: string; idleExpiresAt: string }
}
