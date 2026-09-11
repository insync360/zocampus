// Settings and setup wizard fixtures (Prompt 29): school profile, permissions, logins, integrations, audit log and data settings.
// Fixed values, so every reload is identical. Counts agree with the rest of the app (1,250 students, 32 sections, the staff list).
import type {
  AuditEntry,
  FieldPermissions,
  IntegrationId,
  IntegrationState,
  LoginRole,
  PermissionLevel,
  PermissionMatrix,
  PermissionRole,
  RetentionSettings,
  SchoolProfile,
  SetupDraft,
  UserLogin,
} from '../types'
import { SCHOOL_CODES } from './compliance'
import { routes, school, schoolStats } from './school'
import { staff } from './staff'

// ── School profile ──
/** The profile as it was at load, so a store reset can put the shared `school` object back. */
const PROFILE_DEFAULTS: SchoolProfile = {
  ...structuredClone(school),
  phone: '080 2663 4410',
  email: 'office@aarambhschool.in',
  website: 'www.aarambhschool.in',
  financialYear: 'apr-mar',
  languages: ['English', 'Hindi', 'Kannada'],
}

/** Copies what the shell and printouts read (name, board, address, academic year, logo) onto the shared `school` object. */
export function applySchoolProfile(p: SchoolProfile) {
  Object.assign(school, { name: p.name, board: p.board, address: p.address, academicYear: p.academicYear, logoUrl: p.logoUrl })
}

/** A fresh copy of the default profile. Also resets the shared `school` object (the store's initial state calls it). */
export function defaultSchoolProfile(): SchoolProfile {
  applySchoolProfile(PROFILE_DEFAULTS)
  return structuredClone(PROFILE_DEFAULTS)
}

export const BOARDS = ['CBSE', 'ICSE', 'State board']
export const LANGUAGE_OPTIONS = ['English', 'Hindi', 'Kannada', 'Tamil', 'Telugu', 'Sanskrit', 'French']

// ── Roles and permissions: the one permission table ──
export const PERMISSION_LEVELS: PermissionLevel[] = ['view', 'edit', 'approve']

export const PERMISSION_ROLES: { id: PermissionRole; label: string }[] = [
  { id: 'principal', label: 'Principal' },
  { id: 'admin', label: 'Admin / HM' },
  { id: 'accountant', label: 'Accountant' },
  { id: 'teacher', label: 'Teacher' },
  { id: 'counsellor', label: 'Counsellor' },
  { id: 'parent', label: 'Parent' },
]
export const PERMISSION_ROLE_LABEL = Object.fromEntries(PERMISSION_ROLES.map((r) => [r.id, r.label])) as Record<PermissionRole, string>

const V: PermissionLevel[] = ['view']
const VE: PermissionLevel[] = ['view', 'edit']
const VA: PermissionLevel[] = ['view', 'approve']
const VEA: PermissionLevel[] = ['view', 'edit', 'approve']

/**
 * Who can do what, per module. Fee visibility comes from here (canViewFees): the principal, admin, accountant and parents
 * can view Finance; teachers see fee status only with the "Teachers can see fee status" flag; non-teaching staff never do.
 */
export const DEFAULT_PERMISSIONS: PermissionMatrix = {
  principal: { adm: VA, stu: V, att: VA, aca: VA, fin: VA, hr: VA, com: VEA, ops: V, rep: V, ai: V },
  admin: { adm: VEA, stu: VE, att: VEA, aca: VE, fin: V, hr: VE, com: VE, ops: VE, rep: V },
  accountant: { stu: V, fin: VEA, hr: VE, rep: V },
  teacher: { stu: V, att: VE, aca: VE, com: VE },
  counsellor: { adm: VE, stu: V, com: VE },
  parent: { stu: V, att: V, aca: V, fin: V, com: VE },
}

export const DEFAULT_FIELD_PERMISSIONS: FieldPermissions = { teachersSeeFeeStatus: false, hmSeesSalaries: true }
export const FIELD_PERMISSION_LABEL: Record<keyof FieldPermissions, string> = {
  teachersSeeFeeStatus: 'Teachers can see fee status',
  hmSeesSalaries: 'HM can see salaries',
}

/** App role (session) → its row in the matrix. Non-teaching staff have none. */
export const APP_ROLE_PERMISSION: Partial<Record<string, PermissionRole>> = {
  parent: 'parent',
  teacher: 'teacher',
  principal: 'principal',
  admin: 'admin',
  accountant: 'accountant',
}

// ── Users (staff logins) ──
export const LOGIN_ROLE_LABEL: Record<LoginRole, string> = {
  principal: 'Principal',
  admin: 'Admin / HM',
  accountant: 'Accountant',
  teacher: 'Teacher',
  counsellor: 'Counsellor',
  staff: 'Staff (self-service)',
}

export const emailFor = (name: string) =>
  `${name
    .toLowerCase()
    .replace(/[^a-z\s]/g, '')
    .trim()
    .split(/\s+/)
    .join('.')}@aarambhschool.in`

const LOGIN_ROLE: Record<string, LoginRole> = { 'stf-meera': 'principal', 'stf-ramesh': 'admin', 'stf-shalini': 'accountant', 'stf-divya': 'counsellor' }
/** Invited on 1 Sep and haven't set a password yet (they haven't given bank details either, see data/hr). */
const INVITED = ['stf-prakash', 'stf-neha']
const LAST_ACTIVE: Record<string, string> = {
  'stf-ramesh': '2026-09-10T13:08',
  'stf-shalini': '2026-09-10T12:52',
  'stf-priya': '2026-09-10T12:20',
  'stf-meera': '2026-09-10T11:15',
  'stf-divya': '2026-09-10T10:05',
}
const pad = (n: number) => String(n).padStart(2, '0')

export const userLogins: UserLogin[] = staff.map((s, i) => {
  const invited = INVITED.includes(s.id)
  return {
    id: `usr-${s.id}`,
    staffId: s.id,
    name: s.name,
    email: emailFor(s.name),
    role: LOGIN_ROLE[s.id] ?? (s.type === 'teaching' ? 'teacher' : 'staff'),
    status: invited ? 'invited' : 'active',
    lastActive: invited
      ? undefined
      : (LAST_ACTIVE[s.id] ?? (i % 3 === 0 ? `2026-09-09T${pad(14 + (i % 4))}:${pad((i * 7) % 60)}` : `2026-09-10T${pad(8 + (i % 4))}:${pad((i * 11) % 60)}`)),
    invitedOn: invited ? '2026-09-01' : undefined,
  }
})

// ── Integrations (mocked) ──
export const INTEGRATION_NAME: Record<IntegrationId, string> = {
  whatsapp: 'WhatsApp Business API',
  sms: 'SMS gateway',
  payment: 'Payment gateway',
  biometric: 'Biometric devices',
  gps: 'GPS vendor',
  tally: 'Tally',
  google: 'Google Workspace',
}

/** SMS templates registered on the TRAI DLT portal. Two new ones are waiting for approval. */
export const DLT_TEMPLATES: { id: string; name: string; status: 'approved' | 'pending' }[] = [
  { id: '1107172604581230011', name: 'Absence alert', status: 'approved' },
  { id: '1107172604581230012', name: 'Fee reminder', status: 'approved' },
  { id: '1107172604581230013', name: 'Bus delay', status: 'approved' },
  { id: '1107172604581230014', name: 'PTM reminder', status: 'approved' },
  { id: '1107172604581230015', name: 'Exam results', status: 'pending' },
  { id: '1107172604581230016', name: 'Holiday notice', status: 'pending' },
]

/** Attendance devices. The transport office one has been offline since Tuesday evening. */
export const BIOMETRIC_DEVICES: { id: string; name: string; model: string; lastSync: string; online: boolean }[] = [
  { id: 'bio-1', name: 'Main gate', model: 'eSSL K30 Pro', lastSync: '2026-09-10T13:05', online: true },
  { id: 'bio-2', name: 'Staff room', model: 'eSSL K30 Pro', lastSync: '2026-09-10T12:58', online: true },
  { id: 'bio-3', name: 'Transport office', model: 'eSSL MB160', lastSync: '2026-09-08T17:40', online: false },
]

export const DEFAULT_INTEGRATIONS: IntegrationState[] = [
  { id: 'whatsapp', connected: true, config: { provider: 'Gupshup', number: '+91 80 4718 2200', displayName: 'Aarambh Public School' }, lastTested: '2026-09-09T16:40' },
  { id: 'sms', connected: true, config: { provider: 'MSG91', senderId: 'AARMBH', entityId: '1101561230000041287' }, lastTested: '2026-09-09T16:42' },
  { id: 'payment', connected: true, config: { provider: 'Razorpay', merchantId: 'AARAMBH_BLR', settlement: 'Next working day, to the school account' } },
  { id: 'biometric', connected: true, config: { vendor: 'eSSL', server: 'Sync server in the staff room' } },
  { id: 'gps', connected: true, config: { vendor: 'Trackin', buses: String(routes.length) } },
  { id: 'tally', connected: false, config: { company: '', server: '' } },
  { id: 'google', connected: false, config: { domain: 'aarambhschool.in', admin: '' } },
]

// ── Audit log ──
export const AUDIT_SEED: AuditEntry[] = [
  { id: 'aud-1', at: '2026-04-01T09:30', user: 'Shalini Kamath', area: 'Fees', action: 'Fee structure published', entity: '2026-27', after: 'Classes 1–10' },
  { id: 'aud-2', at: '2026-06-02T11:45', user: 'Ramesh Pai', area: 'Setup wizard', action: 'Step completed', entity: 'Import staff', after: `${staff.length} staff` },
  { id: 'aud-3', at: '2026-06-04T12:10', user: 'Ramesh Pai', area: 'Setup wizard', action: 'Step completed', entity: 'Import students', after: `${schoolStats.students.toLocaleString('en-IN')} students` },
  { id: 'aud-4', at: '2026-08-12T15:20', user: 'Ramesh Pai', area: 'School profile', action: 'Profile updated', entity: 'UDISE code', before: '—', after: SCHOOL_CODES.udise },
  { id: 'aud-5', at: '2026-09-01T10:30', user: 'Ramesh Pai', area: 'Users', action: 'User invited', entity: 'Prakash Naik' },
  { id: 'aud-6', at: '2026-09-01T10:32', user: 'Ramesh Pai', area: 'Users', action: 'User invited', entity: 'Neha Joshi' },
  { id: 'aud-7', at: '2026-09-08T11:05', user: 'Meera Nair', area: 'Roles & permissions', action: 'Permission changed', entity: 'Counsellor · Communication', before: 'View', after: 'View + Edit' },
  { id: 'aud-8', at: '2026-09-09T16:40', user: 'Ramesh Pai', area: 'Integrations', action: 'Integration tested', entity: 'WhatsApp Business API', after: 'OK' },
  { id: 'aud-9', at: '2026-09-09T16:42', user: 'Ramesh Pai', area: 'Integrations', action: 'Integration tested', entity: 'SMS gateway', after: 'OK' },
  { id: 'aud-10', at: '2026-09-10T08:02', user: 'Shalini Kamath', area: 'Users', action: 'Signed in', entity: 'Shalini Kamath' },
]

// ── Data ──
export const BACKUPS = { schedule: 'Every night at 2:00 AM', lastAt: '2026-09-10T02:00', size: '4.2 GB', keptCopies: 30, region: 'Mumbai (India)' }

/** DPDP Act consent from parents, per student (whole school). */
export const DPDP_CONSENT = { recorded: 1_212, total: schoolStats.students, withdrawn: 2 }

export const RETENTION_OPTIONS: Record<keyof RetentionSettings, { value: string; label: string }[]> = {
  attendanceYears: [
    { value: '3', label: '3 years' },
    { value: '5', label: '5 years' },
    { value: '8', label: '8 years' },
  ],
  feeYears: [
    { value: '8', label: '8 years' },
    { value: '10', label: '10 years' },
  ],
  visitorDays: [
    { value: '30', label: '30 days' },
    { value: '90', label: '90 days' },
    { value: '180', label: '180 days' },
  ],
  leaverMonths: [
    { value: '6', label: '6 months' },
    { value: '12', label: '12 months' },
    { value: '24', label: '24 months' },
  ],
}
export const RETENTION_LABEL: Record<keyof RetentionSettings, string> = {
  attendanceYears: 'Attendance and marks',
  feeYears: 'Fee receipts and accounts',
  visitorDays: 'Visitor and gate logs',
  leaverMonths: 'Records of students who have left',
}
export const DEFAULT_RETENTION: RetentionSettings = { attendanceYears: '5', feeYears: '8', visitorDays: '90', leaverMonths: '12' }

// ── Setup wizard ──
export const CBSE_PRESETS: { id: string; label: string; classes: string[]; subjects: string[] }[] = [
  { id: 'primary', label: 'Primary (Classes 1–5)', classes: ['1', '2', '3', '4', '5'], subjects: ['English', 'Hindi', 'Kannada', 'Mathematics', 'EVS', 'Computer'] },
  { id: 'middle', label: 'Middle (Classes 6–8)', classes: ['6', '7', '8'], subjects: ['English', 'Hindi', 'Kannada', 'Mathematics', 'Science', 'Social Science', 'Computer'] },
  { id: 'secondary', label: 'Secondary (Classes 9–10)', classes: ['9', '10'], subjects: ['English', 'Hindi', 'Mathematics', 'Science', 'Social Science', 'Information Technology'] },
]

/** Steps 1–5 were done in June (SETUP_STEPS: 5 of 7). Terms are academic halves; fee instalments are set in Fees. */
export const DEFAULT_SETUP_DRAFT: SetupDraft = {
  yearStart: '2026-04-01',
  yearEnd: '2027-03-31',
  terms: [
    { name: 'Term I', from: '2026-04-01', to: '2026-09-30' },
    { name: 'Term II', from: '2026-10-01', to: '2027-03-31' },
  ],
  classSubjects: Object.fromEntries(CBSE_PRESETS.flatMap((p) => p.classes.map((c) => [c, [...p.subjects]]))),
  staffImport: { file: 'staff-2026-27.xlsx', rows: staff.length, on: '2026-06-02' },
  studentImport: { file: 'students-2026-27.xlsx', rows: schoolStats.students, on: '2026-06-04' },
  feeSkipped: false,
  channels: ['app', 'sms', 'whatsapp'],
  parentLanguage: 'English',
}
