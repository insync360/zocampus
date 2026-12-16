// Design-system metadata. Class names are full literals so Tailwind can see them.
import {
  BookOpen,
  BedDouble,
  Briefcase,
  Bus,
  CalendarCheck,
  ChartColumn,
  GraduationCap,
  MessageSquare,
  Sparkles,
  UserPlus,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import type { CalendarEventType } from '@shared/circulars'
import type { StatusKey } from '@shared/types/status'

export type ModuleKey = 'adm' | 'stu' | 'att' | 'aca' | 'fin' | 'hr' | 'com' | 'ops' | 'hos' | 'rep' | 'ai'

export interface ModuleStyle {
  key: ModuleKey
  name: string
  hex: string
  tintHex?: string
  icon: LucideIcon
  /** solid background */
  bg: string
  /** coloured text (gradient text for AI) */
  text: string
  /** tinted background */
  tint: string
  /** faint ring for chips and light tiles */
  ring: string
  /** icon badge: tint background + module-coloured icon */
  soft: string
  /** solid colour safe for icons (AI's gradient text can't colour an SVG) */
  iconText: string
}

export const MODULES: Record<ModuleKey, ModuleStyle> = {
  adm: { key: 'adm', name: 'Admissions', hex: '#A21CAF', tintHex: '#FDF4FF', icon: UserPlus, bg: 'bg-adm', text: 'text-adm', tint: 'bg-adm-tint', ring: 'ring-adm/20', soft: 'bg-adm-tint text-adm', iconText: 'text-adm' },
  stu: { key: 'stu', name: 'Students', hex: '#2563EB', tintHex: '#EFF6FF', icon: GraduationCap, bg: 'bg-stu', text: 'text-stu', tint: 'bg-stu-tint', ring: 'ring-stu/20', soft: 'bg-stu-tint text-stu', iconText: 'text-stu' },
  att: { key: 'att', name: 'Attendance', hex: '#0F766E', tintHex: '#F0FDFA', icon: CalendarCheck, bg: 'bg-att', text: 'text-att', tint: 'bg-att-tint', ring: 'ring-att/20', soft: 'bg-att-tint text-att', iconText: 'text-att' },
  aca: { key: 'aca', name: 'Academics', hex: '#6D28D9', tintHex: '#F5F3FF', icon: BookOpen, bg: 'bg-aca', text: 'text-aca', tint: 'bg-aca-tint', ring: 'ring-aca/20', soft: 'bg-aca-tint text-aca', iconText: 'text-aca' },
  fin: { key: 'fin', name: 'Finance', hex: '#047857', tintHex: '#ECFDF5', icon: Wallet, bg: 'bg-fin', text: 'text-fin', tint: 'bg-fin-tint', ring: 'ring-fin/20', soft: 'bg-fin-tint text-fin', iconText: 'text-fin' },
  hr: { key: 'hr', name: 'HR & Payroll', hex: '#C2410C', tintHex: '#FFF7ED', icon: Briefcase, bg: 'bg-hr', text: 'text-hr', tint: 'bg-hr-tint', ring: 'ring-hr/20', soft: 'bg-hr-tint text-hr', iconText: 'text-hr' },
  com: { key: 'com', name: 'Communication', hex: '#BE123C', tintHex: '#FFF1F2', icon: MessageSquare, bg: 'bg-com', text: 'text-com', tint: 'bg-com-tint', ring: 'ring-com/20', soft: 'bg-com-tint text-com', iconText: 'text-com' },
  ops: { key: 'ops', name: 'Operations', hex: '#4D7C0F', tintHex: '#F7FEE7', icon: Bus, bg: 'bg-ops', text: 'text-ops', tint: 'bg-ops-tint', ring: 'ring-ops/20', soft: 'bg-ops-tint text-ops', iconText: 'text-ops' },
  // Hostel: the Operations colours as a placeholder until the module gets its own (Task 4).
  hos: { key: 'hos', name: 'Hostel', hex: '#4D7C0F', tintHex: '#F7FEE7', icon: BedDouble, bg: 'bg-ops', text: 'text-ops', tint: 'bg-ops-tint', ring: 'ring-ops/20', soft: 'bg-ops-tint text-ops', iconText: 'text-ops' },
  rep: { key: 'rep', name: 'Reports', hex: '#475569', tintHex: '#F8FAFC', icon: ChartColumn, bg: 'bg-rep', text: 'text-rep', tint: 'bg-rep-tint', ring: 'ring-rep/20', soft: 'bg-rep-tint text-rep', iconText: 'text-rep' },
  ai: { key: 'ai', name: 'AI Copilot', hex: '#4338CA → #DB2777', icon: Sparkles, bg: 'bg-ai', text: 'text-ai', tint: 'bg-paper2', ring: 'ring-brand/20', soft: 'bg-ai text-white', iconText: 'text-brand' },
}

export const MODULE_KEYS = Object.keys(MODULES) as ModuleKey[]

/** Roles that have their own accent colour. Front office uses the admin accent. */
export type AccentRole = 'principal' | 'teacher' | 'parent' | 'admin' | 'accountant'

export const ROLE_ACCENTS: Record<AccentRole, { key: AccentRole; label: string; hex: string; bg: string; text: string }> = {
  principal: { key: 'principal', label: 'Principal', hex: '#4338CA', bg: 'bg-role-principal', text: 'text-role-principal' },
  teacher: { key: 'teacher', label: 'Teacher / staff', hex: '#0F766E', bg: 'bg-role-teacher', text: 'text-role-teacher' },
  parent: { key: 'parent', label: 'Parent', hex: '#BE123C', bg: 'bg-role-parent', text: 'text-role-parent' },
  admin: { key: 'admin', label: 'Admin', hex: '#2563EB', bg: 'bg-role-admin', text: 'text-role-admin' },
  accountant: { key: 'accountant', label: 'Accountant', hex: '#047857', bg: 'bg-role-accountant', text: 'text-role-accountant' },
}

/**
 * Calendar event colours: holiday grey, exam Academics violet, PTM Communication rose, event Operations green, fee due
 * Finance green. Which colour each type takes is CALENDAR_EVENT_TONE in shared/circulars.ts (the native app reads it
 * too); these are its Tailwind classes, written out in full so Tailwind sees them (src/data/__tests__/event-style.test.ts
 * keeps the two in step).
 */
export type EventTypeKey = CalendarEventType
export const EVENT_STYLE: Record<EventTypeKey, { label: string; dot: string; chip: string }> = {
  holiday: { label: 'Holiday', dot: 'bg-ink3/50', chip: 'bg-paper2 text-ink2' },
  exam: { label: 'Exam', dot: 'bg-aca', chip: 'bg-aca-tint text-aca' },
  ptm: { label: 'PTM', dot: 'bg-com', chip: 'bg-com-tint text-com' },
  event: { label: 'Event', dot: 'bg-ops', chip: 'bg-ops-tint text-ops' },
  fee_due: { label: 'Fee due', dot: 'bg-fin', chip: 'bg-fin-tint text-fin' },
}

// Lives in shared/ (the grade rules use it); re-exported so app imports don't change.
export type { StatusKey } from '@shared/types/status'

export const STATUS: Record<StatusKey, { label: string; hex: string; dot: string; text: string; pill: string }> = {
  good: { label: 'Good', hex: '#16A34A', dot: 'bg-good', text: 'text-good', pill: 'bg-good/10 ring-good/25' },
  warn: { label: 'Attention', hex: '#D97706', dot: 'bg-warn', text: 'text-warn', pill: 'bg-warn/10 ring-warn/25' },
  bad: { label: 'Action', hex: '#DC2626', dot: 'bg-bad', text: 'text-bad', pill: 'bg-bad/10 ring-bad/25' },
  neutral: { label: 'Neutral', hex: '#6B7390', dot: 'bg-ink3', text: 'text-ink3', pill: 'bg-paper2 ring-line' },
}

export const NEUTRALS: { token: string; hex: string; use: string; swatch: string }[] = [
  { token: 'ink', hex: '#14213D', use: 'Text', swatch: 'bg-ink' },
  { token: 'ink2', hex: '#3D4663', use: 'Secondary text', swatch: 'bg-ink2' },
  { token: 'ink3', hex: '#6B7390', use: 'Muted text', swatch: 'bg-ink3' },
  { token: 'paper', hex: '#FFFFFF', use: 'Surfaces', swatch: 'bg-paper' },
  { token: 'paper2', hex: '#F4F6FB', use: 'Section backgrounds', swatch: 'bg-paper2' },
  { token: 'line', hex: '#E3E7F0', use: 'Borders', swatch: 'bg-line' },
  { token: 'brand', hex: '#4338CA', use: 'Brand', swatch: 'bg-brand' },
]
