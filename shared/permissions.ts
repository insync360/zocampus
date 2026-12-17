// Permissions (Prompt 6; PRD AUTH-7): one check, can(), used by the API (every route) and by the app (hiding
// controls; hiding is never the only protection). Pure: the caller loads the principal once per request.
//
//   can(principal, action, record?)
//     1. role:  the school's permission table (role × module → view / edit / approve), or a fixed action's roles
//     2. scope: the whole school, the teacher's own sections, a parent's own children, or a person's own record
//     3. state: a closed record is read-only; a locked or moderated one is edited only by someone who can approve
//
// The table is per school (role_permissions, field_permissions); DEFAULT_* below seed it, and are the mock school's
// table (src/mock/data/settings.ts reads them from here).
import type { RoleScope, SchoolRole } from './auth'

/** The modules of the permission table, keyed like the app's design system (src/lib/design.ts ModuleKey). */
export const PERMISSION_MODULES = ['adm', 'stu', 'att', 'aca', 'fin', 'hr', 'com', 'ops', 'hos', 'rep', 'ai'] as const
export type PermissionModule = (typeof PERMISSION_MODULES)[number]

/** The module's name in action names: `students.view`. */
export const MODULE_ACTION_NAME = {
  adm: 'admissions',
  stu: 'students',
  att: 'attendance',
  aca: 'academics',
  fin: 'finance',
  hr: 'hr',
  com: 'communication',
  ops: 'operations',
  hos: 'hostel',
  rep: 'reports',
  ai: 'ai',
} as const satisfies Record<PermissionModule, string>
type ModuleName = (typeof MODULE_ACTION_NAME)[PermissionModule]

export const PERMISSION_LEVELS = ['view', 'edit', 'approve'] as const
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number]

/** The roles that have a column in the permission table (Settings → Roles & permissions). */
export const MATRIX_ROLES = ['principal', 'admin', 'accountant', 'teacher', 'counsellor', 'parent'] as const
export type MatrixRole = (typeof MATRIX_ROLES)[number]

export function isMatrixRole(role: string): role is MatrixRole {
  return (MATRIX_ROLES as readonly string[]).includes(role)
}

/**
 * Actions that are not in the table, fixed by role:
 * - who may run the school's settings, so no change to the table can lock the school out of its own settings;
 * - the sensitive parts of a student's file (Prompt 9), narrower than students.view: documents (Aadhaar, birth
 *   certificates) for the office, the principal and a parent for their own children (DPDP right of access), and office
 *   notes and incidents for the office, the principal and the counsellor (never parents; teachers' own remarks are a
 *   separate module).
 * With a record, a fixed action is also limited to the role's scope (a parent: own children only).
 */
export const FIXED_ACTIONS = {
  'settings.permissions.view': ['admin', 'principal'],
  'settings.permissions.edit': ['admin', 'principal'],
  // Settings → Modules (Prompt 7): which modules the school uses.
  'settings.modules.edit': ['admin', 'principal'],
  // Settings → School profile and the setup wizard (Prompt 8).
  'settings.school.view': ['admin', 'principal'],
  'settings.school.edit': ['admin', 'principal'],
  'audit.view': ['admin', 'principal'],
  'users.invite': ['admin', 'principal'],
  // The handover (Prompt 11, PLAT-6): the school's leaders see the go-live checklist; only the admin signs it off.
  'handover.view': ['admin', 'principal'],
  'handover.sign': ['admin'],
  'students.documents.view': ['admin', 'principal', 'front_office', 'parent'],
  'students.documents.edit': ['admin', 'front_office'],
  'students.notes.view': ['admin', 'principal', 'counsellor'],
  'students.notes.edit': ['admin', 'principal', 'counsellor'],
  // The timetable (Prompt 12, ATT-7): the office builds the week and assigns cover (the console is the admin's; the
  // principal's portal reads it). Narrower than academics.edit, which teachers hold for their own classes' syllabus
  // and homework; it also needs the school's Academics edit, so switching that off for the admin switches it off.
  'timetable.edit': ['admin'],
  // Student leave (Prompt 14, ATT-5): a parent applies for their own children; the class teacher approves or declines
  // (her own class-teacher sections only, by scope). Both also need the school's Attendance levels below.
  'attendance.leave.apply': ['parent'],
  'attendance.leave.decide': ['teacher'],
  // Staff check-in and out (Prompt 14, ATT-6): anyone on the staff checks themselves in (their own record only).
  'attendance.checkin': [
    'teacher',
    'principal',
    'staff',
    'admin',
    'accountant',
    'front_office',
    'counsellor',
    'sales_executive',
    'warden',
  ],
  // Circulars (Prompt 22, COM-1): the office (Communication → Compose) and the principal (Send circular) send them,
  // see their delivery and read figures, and resend to the failed ones. Templates and the school calendar (COM-7) are
  // edited by the same two. All also need the school's Communication edit.
  'communication.circulars.manage': ['admin', 'principal'],
  'communication.templates.edit': ['admin', 'principal'],
  'communication.calendar.edit': ['admin', 'principal'],
  // Homework and syllabus (Prompt 24, COM-8). A teacher posts homework and updates chapter progress for the
  // class-subjects she teaches (the timetable's subject teachers and lessons; checked against the record); a parent
  // opens homework and ticks it done for their own children; the office plans syllabi (Create plan, inline chapter
  // edits, Recalculate expected); the office and the principal nudge a teacher. Each also needs the school's Academics
  // level below.
  'academics.homework.post': ['teacher'],
  'academics.homework.seen': ['parent'],
  'academics.homework.done': ['parent'],
  'academics.syllabus.progress': ['teacher'],
  'academics.syllabus.plan': ['admin'],
  'academics.syllabus.nudge': ['admin', 'principal'],
  // Parent queries (Prompt 23, COM-6): the console answers them as the school, sets their status and assignee. Also
  // needs the school's Communication edit. (PTMs are calendar events, created with communication.calendar.edit; their
  // invites are circulars, sent with communication.circulars.manage.)
  'communication.queries.manage': ['admin', 'principal'],
  // Exams and marks entry (Prompt 25, ACA-1..3). A teacher enters marks on the papers of the class-subjects she teaches
  // (the timetable's subject teachers and lessons; checked against the record); the exam cell (the admin) may enter
  // marks on any paper still open, creates exams, opens marks entry and imports last year's marks. Both also need the
  // school's Academics edit. Reading exams and marks is academics.view for staff (parents see results once Prompt 26
  // publishes them). A submitted paper is locked to everyone here; moderation and publishing are Prompt 26's.
  'academics.marks.enter': ['teacher', 'admin'],
  'academics.exams.manage': ['admin'],
  // Moderation and publishing (Prompt 26, ACA-3, ACA-4). The exam cell (the admin) changes marks on a submitted paper,
  // and corrects one after publishing, always with a reason and a trail (academics.marks.moderate). The exam cell and
  // the principal approve a submitted paper, send it back to the teacher or reopen an approved one
  // (academics.marks.approve), and publish an exam's results, which freezes every report card
  // (academics.results.publish). A teacher never holds any of the three. Each also needs the school's Academics level
  // for the role (FIXED_ACTION_NEEDS): Edit for the admin, Approve for the principal, so switching either off in
  // Settings switches these off too.
  'academics.marks.moderate': ['admin'],
  'academics.marks.approve': ['admin', 'principal'],
  'academics.results.publish': ['admin', 'principal'],
  // Fee reminders and exports (Prompt 20, FEE-9). The office, the accountant and the principal send reminders to
  // families with fees overdue (through the message gateway: the school's channels, test mode and monthly cap) and
  // take fee reports out of ZoCampus as files (CSV, Tally XML; every export is audited). Both also need the school's
  // Finance view, so switching Finance off for a role switches these off too.
  'finance.remind': ['admin', 'principal', 'accountant'],
  'finance.export': ['admin', 'principal', 'accountant'],
  // Online fee payment (Prompt 19, FEE-8). A parent pays online towards their own children's fees (also needs the
  // school's Finance view for parents). The school's payment gateway is connected by the admin alone (its keys take the
  // school's money); the principal and the accountant see that it is connected and whether it works, never a secret.
  'finance.pay_online': ['parent'],
  'settings.gateway.view': ['admin', 'principal', 'accountant'],
  'settings.gateway.edit': ['admin'],
  // Dashboards and reports (Prompt 27, ACA-6). The whole-school dashboard (the admin console's and the principal's
  // Today) is for the office, the principal and the accountant; each figure on it still needs its own module's View
  // (and fee dues the fee_dues rule), so a role sees only the tiles the school's table lets it. Taking a report out
  // of ZoCampus as a file is audited, and also needs the school's Reports view and the report's module.
  'dashboard.view': ['admin', 'principal', 'accountant'],
  'reports.export': ['admin', 'principal', 'accountant'],
  // Staff leave and claims (Prompt 28, HR-1, HR-2). Anyone on the staff applies for their own leave and submits their
  // own claims (their own staff record only, like the check-in; no table level is needed, so non-teaching staff can
  // too). The principal and the admin decide leave requests and claims, never their own (the route checks the record),
  // and also need the school's HR view. An approved claim is paid, with a month's salary or separately, by the office
  // that runs payroll: the admin or the accountant, who also need the school's HR edit. HR's holiday list and balance
  // adjustments are the table's hr.edit.
  'hr.leave.apply': [
    'teacher',
    'principal',
    'staff',
    'admin',
    'accountant',
    'front_office',
    'counsellor',
    'sales_executive',
    'warden',
  ],
  'hr.leave.decide': ['principal', 'admin'],
  'hr.claims.submit': [
    'teacher',
    'principal',
    'staff',
    'admin',
    'accountant',
    'front_office',
    'counsellor',
    'sales_executive',
    'warden',
  ],
  'hr.claims.decide': ['principal', 'admin'],
  'hr.claims.pay': ['admin', 'accountant'],
  // Payroll (Prompt 29, HR-3, HR-4, HR-6). The office that runs payroll (the admin and the accountant) sets salary
  // structures, bank accounts, loans and adjustments, starts, calculates and discards a run (payroll.manage), locks it
  // and publishes its payslips (payroll.lock), and takes the bank transfer sheet out (payroll.export: the one file
  // with full account numbers; audited). The principal reads runs and structures (payroll.view). Each also needs the
  // school's HR level below AND the salaries field rule (the routes check it: switching "HM can see salaries" off
  // takes pay away from the admin and the principal, here too). Anyone on the staff reads their own published
  // payslips (their own staff record only; no table level, so non-teaching staff can too).
  'payroll.view': ['admin', 'principal', 'accountant'],
  'payroll.manage': ['admin', 'accountant'],
  'payroll.lock': ['admin', 'accountant'],
  'payroll.export': ['admin', 'accountant'],
  'payroll.payslips.own': [
    'teacher',
    'principal',
    'staff',
    'admin',
    'accountant',
    'front_office',
    'counsellor',
    'sales_executive',
    'warden',
  ],
  // Privacy (Prompt 35, CMP-1..3). A parent answers the consent questions, raises requests about their own children's
  // data and downloads their own family's export (privacy.own; the routes check each child against the parent's own).
  // The school's leaders see consents, record paper forms, handle requests, set the retention schedule and the
  // grievance contact, and export data (privacy.manage). Erasing a student's data is two steps by two people: one
  // reviews what will be deleted and kept (privacy.manage), another runs it (privacy.erase). Neither is in the Settings
  // table, so no edit there can hand them to a teacher or take them from the school's leaders.
  'privacy.own': ['parent'],
  'privacy.manage': ['admin', 'principal'],
  'privacy.erase': ['admin', 'principal'],
  // The student lifecycle and the year rollover (Prompt 34, CORE-5, CORE-6). The office (the admin) withdraws and
  // reinstates students and issues transfer certificates from the school's gapless series; the principal and the
  // front office read a certificate. The rollover is the admin's: making the next year ready, deciding who is detained
  // or leaves, and the commit itself (which the database checks again against the transaction's actor); the principal
  // reads the plan. Each also needs the school's Students level below, so switching Students off for the admin
  // switches these off too.
  'students.lifecycle.manage': ['admin'],
  'students.certificates.view': ['admin', 'principal', 'front_office'],
  'students.certificates.issue': ['admin'],
  'rollover.view': ['admin', 'principal'],
  'rollover.manage': ['admin'],
  'rollover.commit': ['admin'],
  // Help and support (Prompt 33, BILL-5, BILL-6). Anyone on the staff raises a ticket with the platform team and
  // follows their own (parents ask the school, through queries); the admin and the principal see every ticket the
  // school raised. Support access ("view as school") is the school's to give, by its admin alone (as the handover
  // sign-off is): the admin sees every request and every access there has been, grants or declines a request, and
  // revokes an access at any moment. (The principal is told when access is opened without consent.)
  'support.tickets.raise': [
    'teacher',
    'principal',
    'staff',
    'admin',
    'accountant',
    'front_office',
    'counsellor',
    'sales_executive',
    'warden',
  ],
  'support.tickets.view_all': ['admin', 'principal'],
  'support.access.view': ['admin'],
  'support.access.decide': ['admin'],
  // Admissions field visits (native app Phase 4; docs/superpowers/specs/2026-12-08-admissions-field-visits-design.md).
  // - admissions.field.visit: record a visit and add or edit one's OWN leads, in the app. The sales executive, plus any
  //   member of staff whose "Admissions visits" switch is on (staff.admissions_field): the switch is a flag on the
  //   person, read by can() from Principal.admissionsField, not a role.
  // - admissions.leads.work: own leads, notes and stage changes on the website (the office's Admissions screens).
  // - admissions.leads.assign: assign and reassign leads. admissions.leads.view_all: every lead, not only one's own.
  // - admissions.visits.view: visits with their photos and locations. Never front office (decision 9): it gets the
  //   leads and assigning, but not where a family lives on a map or a child's photo.
  // - admissions.scoreboard.view: the per-person scoreboard.
  // - admissions.field.manage: turn a staff member's "Admissions visits" switch on or off (the staff profile).
  // The office roles in the table (admin, counsellor, principal) also need the school's Admissions view
  // (FIXED_ACTION_NEEDS), so switching Admissions off for a role in Settings takes these away too.
  'admissions.field.visit': ['sales_executive'],
  'admissions.leads.work': ['admin', 'counsellor', 'front_office', 'principal'],
  'admissions.leads.assign': ['admin', 'counsellor', 'front_office', 'principal'],
  'admissions.leads.view_all': ['admin', 'counsellor', 'front_office', 'principal'],
  'admissions.visits.view': ['admin', 'counsellor', 'principal'],
  'admissions.scoreboard.view': ['admin', 'counsellor', 'principal'],
  'admissions.field.manage': ['admin'],
  // Hostel (Dec 2026; docs/superpowers/specs/2026-12-16-hostel-design.md). The admin designs the layout (buildings,
  // floors, rooms, beds); the admin and front office allot beds; the warden takes the night roll call, only in the
  // buildings listed against them (hostel_wardens), and the admin corrects a past one. Fee categories are the admin's
  // and the accountant's. hostel.view and hostel.rollcall.take also go to anyone on the staff listed as a warden of a
  // building (Principal.hostelBuildingIds), for that building only (holdsFixedAction, can). NB: 'hostel.view' is also
  // the name of the module action (hos view): the fixed action wins in can(), and FIXED_ACTION_NEEDS reads the module
  // level directly (canModule).
  'hostel.layout.edit': ['admin'],
  'hostel.allot': ['admin', 'front_office'],
  'hostel.view': ['admin', 'principal', 'front_office', 'accountant', 'warden'],
  'hostel.rollcall.take': ['warden'],
  'hostel.rollcall.correct': ['admin'],
  'hostel.fees.edit': ['admin', 'accountant'],
  // The parent's hostel line (Task 12): where their own child sleeps (building, room, bed), nothing else of the hostel.
  // Own children only (the parent's scope). No table level: parents have no Hostel column; the route needs the school's
  // Hostel switch on (requireHostelOn).
  'hostel.child.view': ['parent'],
} as const satisfies Record<string, readonly SchoolRole[]>
export type FixedAction = keyof typeof FIXED_ACTIONS

/**
 * Publishing an exam's results and reissuing a report card (Prompt 26). Named here for the server's routes: a source
 * scan there (job-enqueue.test.ts) reads any ".publish" as a job being published, so they use the constant.
 */
export const PUBLISH_RESULTS = 'academics.results.publish' as const satisfies FixedAction

/**
 * A fixed action that also needs a table action (for roles in the table): one for every role, or one per role (a role
 * not named needs none).
 */
const FIXED_ACTION_NEEDS: Partial<
  Record<FixedAction, ModuleAction | readonly ModuleAction[] | Partial<Record<SchoolRole, ModuleAction>>>
> = {
  'students.documents.view': 'students.view',
  'students.documents.edit': 'students.view',
  'students.notes.view': 'students.view',
  'students.notes.edit': 'students.view',
  'timetable.edit': 'academics.edit',
  'attendance.leave.apply': 'attendance.view',
  'attendance.leave.decide': 'attendance.edit',
  'communication.circulars.manage': 'communication.edit',
  'communication.templates.edit': 'communication.edit',
  'communication.calendar.edit': 'communication.edit',
  'academics.homework.post': 'academics.edit',
  'academics.homework.seen': 'academics.view',
  'academics.homework.done': 'academics.view',
  'academics.syllabus.progress': 'academics.edit',
  'academics.syllabus.plan': 'academics.edit',
  'academics.syllabus.nudge': 'academics.view',
  'communication.queries.manage': 'communication.edit',
  'academics.marks.enter': 'academics.edit',
  'academics.exams.manage': 'academics.edit',
  'academics.marks.moderate': 'academics.edit',
  'academics.marks.approve': { admin: 'academics.edit', principal: 'academics.approve' },
  'academics.results.publish': { admin: 'academics.edit', principal: 'academics.approve' },
  'finance.remind': 'finance.view',
  'finance.export': 'finance.view',
  'finance.pay_online': 'finance.view',
  'reports.export': 'reports.view',
  'hr.leave.decide': 'hr.view',
  'hr.claims.decide': 'hr.view',
  'hr.claims.pay': 'hr.edit',
  'payroll.view': 'hr.view',
  'payroll.manage': 'hr.edit',
  'payroll.lock': 'hr.edit',
  'payroll.export': 'hr.edit',
  'students.lifecycle.manage': 'students.edit',
  'students.certificates.view': 'students.view',
  'students.certificates.issue': 'students.edit',
  'rollover.view': 'students.view',
  'rollover.manage': 'students.edit',
  'rollover.commit': 'students.edit',
  'admissions.leads.work': 'admissions.view',
  'admissions.leads.assign': 'admissions.view',
  'admissions.leads.view_all': 'admissions.view',
  'admissions.visits.view': 'admissions.view',
  'admissions.scoreboard.view': 'admissions.view',
  'admissions.field.manage': 'admissions.view',
  'hostel.layout.edit': ['hostel.view', 'hostel.edit'],
  'hostel.allot': ['hostel.view', 'hostel.edit'],
  'hostel.view': 'hostel.view',
  'hostel.rollcall.take': ['hostel.view', 'hostel.edit'],
  'hostel.rollcall.correct': ['hostel.view', 'hostel.edit'],
  'hostel.fees.edit': ['hostel.view', 'finance.edit'],
}

export type ModuleAction = `${ModuleName}.${PermissionLevel}`
export type Action = ModuleAction | FixedAction

export function actionOf(module: PermissionModule, level: PermissionLevel): ModuleAction {
  return `${MODULE_ACTION_NAME[module]}.${level}`
}

const MODULE_BY_NAME = new Map<string, PermissionModule>(
  PERMISSION_MODULES.map((m) => [MODULE_ACTION_NAME[m], m] as const),
)

/** Every action, once: the catalogue routes declare from. */
export const ACTIONS: readonly Action[] = [
  ...new Set<Action>([
    ...PERMISSION_MODULES.flatMap((m) => PERMISSION_LEVELS.map((l) => actionOf(m, l))),
    ...(Object.keys(FIXED_ACTIONS) as FixedAction[]),
  ]),
]
const ACTION_SET = new Set<string>(ACTIONS)

export function isAction(value: string): value is Action {
  return ACTION_SET.has(value)
}

/** `students.view` → { module: 'stu', level: 'view' }; null for fixed or unknown actions. */
export function parseAction(action: string): { module: PermissionModule; level: PermissionLevel } | null {
  const dot = action.indexOf('.')
  if (dot < 0 || action.indexOf('.', dot + 1) >= 0) return null
  const module = MODULE_BY_NAME.get(action.slice(0, dot))
  const level = action.slice(dot + 1)
  if (!module || !(PERMISSION_LEVELS as readonly string[]).includes(level)) return null
  return { module, level: level as PermissionLevel }
}

export type ModuleLevels = Partial<Record<PermissionModule, PermissionLevel[]>>
export type PermissionMatrix = Record<MatrixRole, ModuleLevels>

const V: PermissionLevel[] = ['view']
const VE: PermissionLevel[] = ['view', 'edit']
const VA: PermissionLevel[] = ['view', 'approve']
const VEA: PermissionLevel[] = ['view', 'edit', 'approve']

/**
 * The mock school's table, and every new school's starting point. Fee visibility for teachers is a field rule
 * (fee_dues), not Finance: teachers see fee status only with "Teachers can see fee status".
 */
export const DEFAULT_PERMISSIONS: PermissionMatrix = {
  principal: { adm: VA, stu: V, att: VA, aca: VA, fin: VA, hr: VA, com: VEA, ops: V, hos: V, rep: V, ai: V },
  admin: { adm: VEA, stu: VE, att: VEA, aca: VE, fin: V, hr: VE, com: VE, ops: VE, hos: VE, rep: V },
  accountant: { stu: V, fin: VEA, hr: VE, hos: V, rep: V },
  teacher: { stu: V, att: VE, aca: VE, com: VE },
  counsellor: { adm: VE, stu: V, com: VE },
  parent: { stu: V, att: V, aca: V, fin: V, com: VE },
}

/** Sensitive fields that responses strip unless the role's flag is on. */
export const FIELD_KEYS = ['salaries', 'fee_dues', 'guardian_phones', 'health_notes'] as const
export type FieldKey = (typeof FIELD_KEYS)[number]
export type FieldPermissions = Record<FieldKey, Record<MatrixRole, boolean>>

const fieldRow = (allowed: readonly MatrixRole[]): Record<MatrixRole, boolean> =>
  Object.fromEntries(MATRIX_ROLES.map((r) => [r, allowed.includes(r)])) as Record<MatrixRole, boolean>

/**
 * The mock's two switches (teachers don't see fee status; the HM, and with it the principal, sees salaries) plus our
 * defaults for the rest: the accountant sees pay (payroll is theirs); parents see their own children's dues, phones
 * and health notes; teachers and the counsellor see guardian phones and health notes (allergies, who to call).
 */
export const DEFAULT_FIELD_PERMISSIONS: FieldPermissions = {
  salaries: fieldRow(['principal', 'admin', 'accountant']),
  fee_dues: fieldRow(['principal', 'admin', 'accountant', 'parent']),
  guardian_phones: fieldRow(['principal', 'admin', 'accountant', 'teacher', 'counsellor', 'parent']),
  health_notes: fieldRow(['principal', 'admin', 'teacher', 'counsellor', 'parent']),
}

/** The switches in Settings → Roles & permissions → Field-level permissions, as field rows. */
export const FIELD_FLAGS = {
  teachersSeeFeeStatus: { field: 'fee_dues', roles: ['teacher'] },
  hmSeesSalaries: { field: 'salaries', roles: ['admin', 'principal'] },
} as const satisfies Record<string, { field: FieldKey; roles: readonly MatrixRole[] }>
export type FieldFlag = keyof typeof FIELD_FLAGS

/** The Settings table's rule: Edit or Approve also give View; clearing View removes all three. */
export function withLevel(current: readonly PermissionLevel[], level: PermissionLevel, on: boolean): PermissionLevel[] {
  const wanted = new Set<PermissionLevel>(current)
  if (on) {
    wanted.add(level)
    wanted.add('view')
  } else if (level === 'view') wanted.clear()
  else wanted.delete(level)
  return PERMISSION_LEVELS.filter((l) => wanted.has(l))
}

/** Levels in table order, with View added when Edit or Approve is there. */
export function normalizeLevels(levels: readonly PermissionLevel[]): PermissionLevel[] {
  const set = new Set(levels)
  if (set.size) set.add('view')
  return PERMISSION_LEVELS.filter((l) => set.has(l))
}

/** Who is asking: loaded once per request (server) or from /api/v1/me (app). */
export interface Principal {
  userId: string
  role: SchoolRole
  scope: RoleScope
  /** The person's staff record here, if any. */
  staffId: string | null
  /** Teachers: their sections (this year). */
  sectionIds: readonly string[]
  /** Parents: their children. */
  childIds: readonly string[]
  /** The role's row of the school's table. */
  modules: ModuleLevels
  /** The role's field flags. */
  fields: Partial<Record<FieldKey, boolean>>
  /**
   * The person's staff record has the "Admissions visits" switch on (staff.admissions_field, Phase 4): it grants
   * admissions.field.visit whatever the staff role. Absent or false otherwise (parents never).
   */
  admissionsField?: boolean
  /**
   * The buildings the person is warden of (hostel_wardens, by their staff id). Non-empty, with a staff id, it grants
   * hostel.view and hostel.rollcall.take for those buildings only, whatever the staff role. The warden role is limited
   * to them too (scope own_hostel).
   */
  hostelBuildingIds?: readonly string[]
  /**
   * Set only for a support view (Prompt 33): a platform team member looking at the school read-only. Such a
   * principal is nobody at the school: can() answers it from SUPPORT_VIEW_ACTIONS alone, whatever its role, modules
   * and scope say (they are filled in only so screens built for the office can draw).
   */
  support?: SupportPrincipal
}

/** Who is looking, in a support view. */
export interface SupportPrincipal {
  grantId: string
  platformUserId: string
  name: string
}

/**
 * Everything a support view may do: look. Module views of the v1 modules and the read-only settings, never an edit,
 * an approval, a send, a payment, an export, a student's documents or notes, anything about pay (salaries, payslips,
 * bank accounts), or the payment gateway's settings. The
 * server's route allowlist (server/src/support/readable.ts) is narrower still; this is the second lock.
 */
export const SUPPORT_VIEW_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'students.view',
  'attendance.view',
  'academics.view',
  'finance.view',
  'hr.view',
  'communication.view',
  'reports.view',
  'dashboard.view',
  'settings.school.view',
  'settings.permissions.view',
  'audit.view',
  'handover.view',
])

/** The field rules of a support view: fee dues (most questions are about fees); never pay, phones or health notes. */
export const SUPPORT_VIEW_FIELDS: Record<FieldKey, boolean> = {
  salaries: false,
  fee_dues: true,
  guardian_phones: false,
  health_notes: false,
}

/** The principal of a support view: the office's whole-school view, with View on the v1 modules and nothing else. */
export function supportPrincipal(support: SupportPrincipal): Principal {
  const modules: ModuleLevels = {}
  for (const action of SUPPORT_VIEW_ACTIONS) {
    const parsed = parseAction(action)
    if (parsed) modules[parsed.module] = ['view']
  }
  return {
    userId: support.platformUserId,
    role: 'admin',
    scope: 'school',
    staffId: null,
    sectionIds: [],
    childIds: [],
    modules,
    fields: { ...SUPPORT_VIEW_FIELDS },
    support,
  }
}

export type RecordState = 'open' | 'locked' | 'moderated' | 'closed'

/** What a record is, for the scope and state checks. Omit it to ask whether the role may do this at all. */
export interface PermissionRecord {
  sectionId?: string | null
  studentId?: string | null
  staffId?: string | null
  /** A hostel building (hostel.* actions): checked against Principal.hostelBuildingIds for the warden. */
  buildingId?: string | null
  state?: RecordState
}

/**
 * Module levels for roles without a column in the school's table, fixed like FIXED_ACTIONS (no edit to the table
 * changes them). Front office does the office's student work, so it views students (whole school) and allots hostel beds.
 */
export const FIXED_MODULE_LEVELS: Partial<Record<SchoolRole, ModuleLevels>> = {
  front_office: { stu: ['view'], hos: ['view', 'edit'] },
  // The warden's Hostel levels: the actions are limited to their own buildings (can, own_hostel).
  warden: { hos: ['view', 'edit'] },
}

/** A role's module levels: its row of the school's table, or its fixed levels. */
export function moduleLevelsOf(role: SchoolRole, tableRow: ModuleLevels): ModuleLevels {
  if (isMatrixRole(role)) return tableRow
  const fixed = FIXED_MODULE_LEVELS[role] ?? {}
  return Object.fromEntries(Object.entries(fixed).map(([m, levels]) => [m, [...levels]])) as ModuleLevels
}

export function principalFor(
  role: SchoolRole,
  scope: RoleScope,
  matrix: PermissionMatrix,
  fields: FieldPermissions,
  ids: { userId: string; staffId: string | null; sectionIds: readonly string[]; childIds: readonly string[] },
): Principal {
  const modules: ModuleLevels = {}
  const flags: Partial<Record<FieldKey, boolean>> = {}
  if (isMatrixRole(role)) {
    for (const m of PERMISSION_MODULES) {
      const levels = matrix[role][m]
      if (levels?.length) modules[m] = [...levels]
    }
    for (const f of FIELD_KEYS) flags[f] = fields[f][role]
  }
  return { ...ids, role, scope, modules: moduleLevelsOf(role, modules), fields: flags }
}

export function can(principal: Principal, action: Action, record?: PermissionRecord): boolean {
  // A support view is checked first and on its own list: nothing below (roles, the school's table, scope) applies.
  if (principal.support) return SUPPORT_VIEW_ACTIONS.has(action)
  if (Object.hasOwn(FIXED_ACTIONS, action)) {
    if (!holdsFixedAction(principal, action as FixedAction)) return false
    // The student-file actions also need the school's Students view for a role in its table, so switching Students
    // off for a role (Settings) switches these off too. Front office has no column and keeps its fixed grant. The
    // hostel actions need the Hostel levels for every role (the warden and front office have fixed levels), so the
    // module being off for a role refuses them all.
    const need = FIXED_ACTION_NEEDS[action as FixedAction]
    const needed =
      typeof need === 'string'
        ? [need]
        : Array.isArray(need)
          ? need
          : need
            ? [(need as Record<string, ModuleAction>)[principal.role]]
            : []
    const hostel = action.startsWith('hostel.')
    const bound = buildingBound(principal, action as FixedAction)
    if (bound && !inOwnBuildings(principal, record)) return false
    // Someone who holds the action only through being listed as a warden (any role but the warden itself) has no Hostel
    // levels in their role's row, so no table need applies (like admissions.field.visit): the listing is the grant.
    // The warden and the school-scope roles keep the needs. The school's own Hostel switch (Settings -> Modules) is
    // not read here: it never reaches can(), the routes enforce it (requireHostelOn).
    const grantOnly = bound && principal.role !== 'warden'
    // A building-bound action is answered on the person's own buildings, not their staff role's scope (a teacher's own
    // sections), so the table levels are read without the record.
    if (!grantOnly)
      for (const n of needed)
        if (n && (hostel || isMatrixRole(principal.role)) && !canModule(principal, n, bound ? undefined : record))
          return false
    if (bound) return true
    // A fixed action on a record is still limited to the role's scope (a parent: own children).
    return !record || inScope(principal, record)
  }
  return canModule(principal, action, record)
}

/** The school's table: the role's levels for a module action, with the record's scope and state. */
function canModule(principal: Principal, action: Action, record?: PermissionRecord): boolean {
  const parsed = parseAction(action)
  if (!parsed) return false
  const levels = principal.modules[parsed.module] ?? []
  if (!levels.includes(parsed.level)) return false
  if (!record) return true
  if (!inScope(principal, record)) return false
  switch (record.state) {
    case 'closed':
      return parsed.level === 'view'
    case 'locked':
    case 'moderated':
      return parsed.level !== 'edit' || levels.includes('approve')
    default:
      return true
  }
}

/** The hostel actions a building's warden holds, and so are limited to the buildings listed against them. */
const BUILDING_ACTIONS: readonly FixedAction[] = ['hostel.view', 'hostel.rollcall.take']

/**
 * Whether the action is answered on the person's own hostel buildings: the warden always, and anyone on the staff who
 * holds it only because they are listed as a warden (their role does not name it). School-scope roles that name
 * hostel.view see every building.
 */
function buildingBound(principal: Principal, action: FixedAction): boolean {
  if (!BUILDING_ACTIONS.includes(action)) return false
  return principal.role === 'warden' || !(FIXED_ACTIONS[action] as readonly SchoolRole[]).includes(principal.role)
}

/** The record names a building the principal is warden of (a record with no building is refused). */
function inOwnBuildings(principal: Principal, record: PermissionRecord | undefined): boolean {
  return Boolean(record?.buildingId && principal.hostelBuildingIds?.includes(record.buildingId))
}

/**
 * Whether the principal's role (or, for admissions.field.visit, the "Admissions visits" switch on their staff record,
 * and for hostel.view and hostel.rollcall.take, being listed as a warden of a building) holds a fixed action, before
 * the table's needs and the scope. A parent session never takes either grant.
 */
export function holdsFixedAction(principal: Principal, action: FixedAction): boolean {
  if ((FIXED_ACTIONS[action] as readonly SchoolRole[]).includes(principal.role)) return true
  if (principal.staffId === null || principal.role === 'parent') return false
  if (action === 'admissions.field.visit') return principal.admissionsField === true
  return BUILDING_ACTIONS.includes(action) && (principal.hostelBuildingIds?.length ?? 0) > 0
}

function inScope(p: Principal, record: PermissionRecord): boolean {
  switch (p.scope) {
    case 'school':
      return true
    case 'own_sections':
      if (record.sectionId) return p.sectionIds.includes(record.sectionId)
      return Boolean(record.staffId && p.staffId && record.staffId === p.staffId)
    case 'own_children':
      return Boolean(record.studentId && p.childIds.includes(record.studentId))
    case 'self':
      return Boolean(record.staffId && p.staffId && record.staffId === p.staffId)
    case 'own_hostel':
      // A hostel record is the warden's by its building; anything else (check-in, leave, payslips) by their own staff record.
      if (record.buildingId) return inOwnBuildings(p, record)
      return Boolean(record.staffId && p.staffId && record.staffId === p.staffId)
    default:
      return false
  }
}

export function canSeeField(principal: Principal, field: FieldKey): boolean {
  return principal.fields[field] === true
}

/** GET /api/v1/settings/permissions, and the body of PUT (every part optional on PUT). */
export interface PermissionSettings {
  matrix: PermissionMatrix
  fields: FieldPermissions
}

/** The signed-in person's own permissions, in GET /api/v1/me. */
export interface MyPermissions {
  scope: RoleScope
  modules: ModuleLevels
  fields: Partial<Record<FieldKey, boolean>>
  /** Fixed actions this role may take. */
  actions: FixedAction[]
}

/** GET /api/v1/audit */
export interface AuditEntryDto {
  id: string
  occurredAt: string
  actor: { type: 'user' | 'platform' | 'system'; id: string | null; name: string | null }
  action: string
  entityType: string
  entityId: string | null
  entityKey: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

export interface AuditPage {
  entries: AuditEntryDto[]
  /** Pass back as ?cursor= for the next (older) page; null on the last page. */
  nextCursor: string | null
}
