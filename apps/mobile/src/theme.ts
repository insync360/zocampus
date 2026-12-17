// Design tokens, copied from CLAUDE.md "Design system" (the web app's src/index.css @theme).
// Every colour here means something: neutral, status, role accent or module identity.

export type AppRole = 'parent' | 'teacher' | 'principal' | 'staff' | 'sales_executive' | 'warden'

export const colors = {
  ink: '#14213D',
  ink2: '#3D4663',
  ink3: '#6B7390',
  paper: '#FFFFFF',
  paper2: '#F4F6FB',
  line: '#E3E7F0',
  brand: '#4338CA',
  good: '#16A34A',
  warn: '#D97706',
  bad: '#DC2626',
} as const

/** Role accents: primary button and active tab. An app session never carries admin or accountant. */
export const roleAccent: Record<AppRole, string> = {
  principal: '#4338CA',
  teacher: '#0F766E',
  staff: '#0F766E',
  // Admissions field visits (Phase 4): staff, so the staff teal.
  sales_executive: '#0F766E',
  // The hostel warden (night roll call): staff, so the staff teal.
  warden: '#0F766E',
  parent: '#BE123C',
}

/** Module colour and tint pairs. `ai` is the one gradient in the web app; here it is its start colour. */
export const modules = {
  admissions: { color: '#A21CAF', tint: '#FDF4FF' },
  students: { color: '#2563EB', tint: '#EFF6FF' },
  attendance: { color: '#0F766E', tint: '#F0FDFA' },
  academics: { color: '#6D28D9', tint: '#F5F3FF' },
  finance: { color: '#047857', tint: '#ECFDF5' },
  hr: { color: '#C2410C', tint: '#FFF7ED' },
  communication: { color: '#BE123C', tint: '#FFF1F2' },
  operations: { color: '#4D7C0F', tint: '#F7FEE7' },
  reports: { color: '#475569', tint: '#F8FAFC' },
  // Hostel (Dec 2026): Operations' family, as the web's module chip.
  hostel: { color: '#4D7C0F', tint: '#F7FEE7' },
  ai: { color: '#4338CA', tint: '#EEF2FF' },
} as const

export type ModuleKey = keyof typeof modules

export const radii = { control: 8, card: 12, panel: 16 } as const

/** 48 on a phone (the web app's --spacing-control override below md). */
export const sizes = { control: 48, hitSlop: 8 } as const

/** The hitSlop that brings a smaller control (a 28 dp checkbox) up to a 48 dp touch target. */
export const hitSlopFor = (size: number) => Math.max(0, Math.ceil((sizes.control - size) / 2))

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const

/**
 * Plus Jakarta Sans, loaded with expo-font (see src/fonts.ts). React Native has no font-family fallback
 * list, so Devanagari, Kannada and Telugu text asks for its Noto face explicitly; anything else missing falls
 * back to the system font.
 */
export type FontWeight = 'regular' | 'medium' | 'semibold' | 'bold' | 'extrabold'
export type Script = 'latin' | 'devanagari' | 'kannada' | 'telugu'

export const fontFamily: Record<Script, Record<FontWeight, string>> = {
  latin: {
    regular: 'PlusJakartaSans_400Regular',
    medium: 'PlusJakartaSans_500Medium',
    semibold: 'PlusJakartaSans_600SemiBold',
    bold: 'PlusJakartaSans_700Bold',
    extrabold: 'PlusJakartaSans_800ExtraBold',
  },
  devanagari: {
    regular: 'NotoSansDevanagari_400Regular',
    medium: 'NotoSansDevanagari_500Medium',
    semibold: 'NotoSansDevanagari_600SemiBold',
    bold: 'NotoSansDevanagari_700Bold',
    extrabold: 'NotoSansDevanagari_700Bold',
  },
  kannada: {
    regular: 'NotoSansKannada_400Regular',
    medium: 'NotoSansKannada_500Medium',
    semibold: 'NotoSansKannada_600SemiBold',
    bold: 'NotoSansKannada_700Bold',
    extrabold: 'NotoSansKannada_700Bold',
  },
  telugu: {
    regular: 'NotoSansTelugu_400Regular',
    medium: 'NotoSansTelugu_500Medium',
    semibold: 'NotoSansTelugu_600SemiBold',
    bold: 'NotoSansTelugu_700Bold',
    extrabold: 'NotoSansTelugu_700Bold',
  },
}

export const theme = { colors, roleAccent, modules, radii, sizes, spacing, fontFamily } as const

/** The accent colour for a role. */
export function useAccent(role: AppRole): string {
  return roleAccent[role]
}

/** Status colours and tints for pills and dots. */
export const status = {
  good: { color: colors.good, tint: '#F0FDF4' },
  warn: { color: colors.warn, tint: '#FFFBEB' },
  bad: { color: colors.bad, tint: '#FEF2F2' },
} as const
