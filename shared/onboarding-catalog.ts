// What onboarding seeds a new school with (Prompt 8; PRD PLAT-4, CORE-7): boards, states, class templates, subjects
// per board, grading schemes and holidays per state. Pure data and pure rules, shared by the platform console (the
// wizard's choices and preview) and the API (shared/onboarding.ts buildOnboardingSeed turns them into rows).
//
// Holiday dates: Karnataka's list is the demo school's 2026-27 list (src/mock/data/hr.ts, without the school's own
// Dussehra break). Festival dates move every year and differ by state, so other states start with the fixed-date
// national days (plus their own state day where it is a fixed date), and each school adds the rest in HR → Holidays.
// Every list here should be checked against the state's gazette before a school goes live.

export type BoardKey = 'cbse' | 'icse' | 'state'

export const BOARDS: readonly { key: BoardKey; label: string }[] = [
  { key: 'cbse', label: 'CBSE' },
  { key: 'icse', label: 'ICSE' },
  { key: 'state', label: 'State board' },
]

export const BOARD_LABEL: Record<BoardKey, string> = { cbse: 'CBSE', icse: 'ICSE', state: 'State board' }

/** States and union territories, with their GST state code (the first two digits of a GSTIN). */
export const INDIAN_STATES: readonly { name: string; gstCode: string }[] = [
  { name: 'Andaman and Nicobar Islands', gstCode: '35' },
  { name: 'Andhra Pradesh', gstCode: '37' },
  { name: 'Arunachal Pradesh', gstCode: '12' },
  { name: 'Assam', gstCode: '18' },
  { name: 'Bihar', gstCode: '10' },
  { name: 'Chandigarh', gstCode: '04' },
  { name: 'Chhattisgarh', gstCode: '22' },
  { name: 'Dadra and Nagar Haveli and Daman and Diu', gstCode: '26' },
  { name: 'Delhi', gstCode: '07' },
  { name: 'Goa', gstCode: '30' },
  { name: 'Gujarat', gstCode: '24' },
  { name: 'Haryana', gstCode: '06' },
  { name: 'Himachal Pradesh', gstCode: '02' },
  { name: 'Jammu and Kashmir', gstCode: '01' },
  { name: 'Jharkhand', gstCode: '20' },
  { name: 'Karnataka', gstCode: '29' },
  { name: 'Kerala', gstCode: '32' },
  { name: 'Ladakh', gstCode: '38' },
  { name: 'Lakshadweep', gstCode: '31' },
  { name: 'Madhya Pradesh', gstCode: '23' },
  { name: 'Maharashtra', gstCode: '27' },
  { name: 'Manipur', gstCode: '14' },
  { name: 'Meghalaya', gstCode: '17' },
  { name: 'Mizoram', gstCode: '15' },
  { name: 'Nagaland', gstCode: '13' },
  { name: 'Odisha', gstCode: '21' },
  { name: 'Puducherry', gstCode: '34' },
  { name: 'Punjab', gstCode: '03' },
  { name: 'Rajasthan', gstCode: '08' },
  { name: 'Sikkim', gstCode: '11' },
  { name: 'Tamil Nadu', gstCode: '33' },
  { name: 'Telangana', gstCode: '36' },
  { name: 'Tripura', gstCode: '16' },
  { name: 'Uttar Pradesh', gstCode: '09' },
  { name: 'Uttarakhand', gstCode: '05' },
  { name: 'West Bengal', gstCode: '19' },
]

export function isIndianState(name: string): boolean {
  return INDIAN_STATES.some((s) => s.name === name)
}

// ── Classes and sections ────────────────────────────────────────────────────────────────────────────────────────────

export interface ClassTemplate {
  id: string
  label: string
  /** In teaching order. */
  classes: readonly string[]
  /** Section names given to every class. */
  sections: readonly string[]
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i))
const PRE_PRIMARY = ['Nursery', 'LKG', 'UKG']

export const CLASS_TEMPLATES: readonly ClassTemplate[] = [
  {
    id: 'nursery-10-2',
    label: 'Nursery–10, 2 sections',
    classes: [...PRE_PRIMARY, ...range(1, 10)],
    sections: ['A', 'B'],
  },
  { id: '1-10-2', label: '1–10, 2 sections', classes: range(1, 10), sections: ['A', 'B'] },
  { id: '1-12-3', label: '1–12, 3 sections', classes: range(1, 12), sections: ['A', 'B', 'C'] },
  {
    id: 'nursery-12-2',
    label: 'Nursery–12, 2 sections',
    classes: [...PRE_PRIMARY, ...range(1, 12)],
    sections: ['A', 'B'],
  },
]

export function classTemplate(id: string): ClassTemplate | undefined {
  return CLASS_TEMPLATES.find((t) => t.id === id)
}

// ── Subjects ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SubjectSeed {
  name: string
  code: string
  shortName?: string
}

/** The state's own language, taught as a language subject (Hindi-speaking states have Hindi already). */
const REGIONAL_LANGUAGE: Record<string, SubjectSeed> = {
  Karnataka: { name: 'Kannada', code: 'KAN' },
  'Tamil Nadu': { name: 'Tamil', code: 'TAM' },
  Puducherry: { name: 'Tamil', code: 'TAM' },
  Kerala: { name: 'Malayalam', code: 'MAL' },
  Lakshadweep: { name: 'Malayalam', code: 'MAL' },
  Maharashtra: { name: 'Marathi', code: 'MAR' },
  Goa: { name: 'Konkani', code: 'KOK' },
  Telangana: { name: 'Telugu', code: 'TEL' },
  'Andhra Pradesh': { name: 'Telugu', code: 'TEL' },
  Gujarat: { name: 'Gujarati', code: 'GUJ' },
  'West Bengal': { name: 'Bengali', code: 'BEN' },
  Tripura: { name: 'Bengali', code: 'BEN' },
  Punjab: { name: 'Punjabi', code: 'PUN' },
  Odisha: { name: 'Odia', code: 'ODI' },
  Assam: { name: 'Assamese', code: 'ASM' },
}

const S = {
  ENG: { name: 'English', code: 'ENG' },
  HIN: { name: 'Hindi', code: 'HIN' },
  MAT: { name: 'Mathematics', code: 'MAT', shortName: 'Maths' },
  SCI: { name: 'Science', code: 'SCI' },
  SST: { name: 'Social Science', code: 'SST' },
  EVS: { name: 'Environmental Studies', code: 'EVS', shortName: 'EVS' },
  CS: { name: 'Computer Science', code: 'CS', shortName: 'Computers' },
  PE: { name: 'Physical Education', code: 'PE', shortName: 'PE' },
  ART: { name: 'Art & Craft', code: 'ART' },
  PHY: { name: 'Physics', code: 'PHY' },
  CHE: { name: 'Chemistry', code: 'CHE' },
  BIO: { name: 'Biology', code: 'BIO' },
  HCG: { name: 'History & Civics', code: 'HCG' },
  GEO: { name: 'Geography', code: 'GEO' },
  CA: { name: 'Computer Applications', code: 'CA', shortName: 'Computers' },
  ACC: { name: 'Accountancy', code: 'ACC' },
  BST: { name: 'Business Studies', code: 'BST' },
  ECO: { name: 'Economics', code: 'ECO' },
} as const satisfies Record<string, SubjectSeed>

const SENIOR = [S.PHY, S.CHE, S.BIO, S.ACC, S.BST, S.ECO]

/** The subjects a school starts with: the board's list, the state's language, and senior subjects for 11–12. */
export function subjectsFor(board: BoardKey, state: string, classes: readonly string[]): SubjectSeed[] {
  const regional = REGIONAL_LANGUAGE[state]
  const languages = board === 'state' ? [regional, S.ENG, S.HIN] : [S.ENG, S.HIN, regional]
  const core =
    board === 'icse'
      ? [S.MAT, S.PHY, S.CHE, S.BIO, S.HCG, S.GEO, S.EVS, S.CA, S.PE, S.ART]
      : [S.MAT, S.SCI, S.SST, S.EVS, S.CS, S.PE, S.ART]
  const senior = classes.some((c) => c === '11' || c === '12') ? SENIOR : []
  const out: SubjectSeed[] = []
  for (const subject of [...languages, ...core, ...senior]) {
    if (subject && !out.some((s) => s.code === subject.code)) out.push({ ...subject })
  }
  return out
}

// ── Grading ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type GradingSchemeKey = 'cbse' | 'icse' | 'state'

export interface GradingScheme {
  key: GradingSchemeKey
  label: string
  /** Highest first; the last band starts at 0. */
  bands: readonly { grade: string; minPct: number }[]
}

export const GRADING_SCHEMES: Record<GradingSchemeKey, GradingScheme> = {
  cbse: {
    key: 'cbse',
    label: 'CBSE 8-point (A1–E)',
    bands: [
      { grade: 'A1', minPct: 91 },
      { grade: 'A2', minPct: 81 },
      { grade: 'B1', minPct: 71 },
      { grade: 'B2', minPct: 61 },
      { grade: 'C1', minPct: 51 },
      { grade: 'C2', minPct: 41 },
      { grade: 'D', minPct: 33 },
      { grade: 'E', minPct: 0 },
    ],
  },
  icse: {
    key: 'icse',
    label: 'ICSE-style (A–F)',
    bands: [
      { grade: 'A', minPct: 90 },
      { grade: 'B', minPct: 75 },
      { grade: 'C', minPct: 60 },
      { grade: 'D', minPct: 45 },
      { grade: 'E', minPct: 33 },
      { grade: 'F', minPct: 0 },
    ],
  },
  state: {
    key: 'state',
    label: 'State board (A+–D)',
    bands: [
      { grade: 'A+', minPct: 90 },
      { grade: 'A', minPct: 80 },
      { grade: 'B+', minPct: 70 },
      { grade: 'B', minPct: 60 },
      { grade: 'C+', minPct: 50 },
      { grade: 'C', minPct: 35 },
      { grade: 'D', minPct: 0 },
    ],
  },
}

export const GRADING_SCHEME_KEYS = Object.keys(GRADING_SCHEMES) as GradingSchemeKey[]

/** The grade for a percentage (0–100) under a scheme. */
export function gradeFor(scheme: GradingSchemeKey, pct: number): string {
  const bands = GRADING_SCHEMES[scheme].bands
  return (bands.find((b) => pct >= b.minPct) ?? bands[bands.length - 1]!).grade
}

/** A board's usual scheme: CBSE's 8-point scale, ICSE's, or the state board's. */
export function defaultGradingFor(board: BoardKey): GradingSchemeKey {
  return board
}

// ── Holidays ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type HolidayKind = 'national' | 'state' | 'festival' | 'school'

export interface HolidaySeed {
  date: string
  name: string
  kind: HolidayKind
}

/** Fixed-date national holidays in an academic year (April to March). */
function nationalDays(startYear: number): HolidaySeed[] {
  return [
    { date: `${startYear}-04-14`, name: 'Ambedkar Jayanti', kind: 'national' },
    { date: `${startYear}-08-15`, name: 'Independence Day', kind: 'national' },
    { date: `${startYear}-10-02`, name: 'Gandhi Jayanti', kind: 'national' },
    { date: `${startYear}-12-25`, name: 'Christmas', kind: 'festival' },
    { date: `${startYear + 1}-01-26`, name: 'Republic Day', kind: 'national' },
  ]
}

/** State days on a fixed date, added to the national ones. */
const STATE_DAYS: Record<string, (startYear: number) => HolidaySeed[]> = {
  Maharashtra: (y) => [{ date: `${y}-05-01`, name: 'Maharashtra Day', kind: 'state' }],
  Gujarat: (y) => [{ date: `${y}-05-01`, name: 'Gujarat Day', kind: 'state' }],
  Telangana: (y) => [{ date: `${y}-06-02`, name: 'Telangana Formation Day', kind: 'state' }],
}

/** Full lists, by academic year (festival dates move every year). Karnataka 2026-27: the demo school's list. */
const STATE_LISTS: Record<string, Record<string, HolidaySeed[]>> = {
  Karnataka: {
    '2026-27': [
      { date: '2026-04-14', name: 'Ambedkar Jayanti', kind: 'national' },
      { date: '2026-05-01', name: 'May Day', kind: 'state' },
      { date: '2026-08-15', name: 'Independence Day', kind: 'national' },
      { date: '2026-09-14', name: 'Ganesh Chaturthi', kind: 'festival' },
      { date: '2026-10-02', name: 'Gandhi Jayanti', kind: 'national' },
      { date: '2026-11-01', name: 'Kannada Rajyotsava', kind: 'state' },
      { date: '2026-11-10', name: 'Deepavali (Balipadyami)', kind: 'festival' },
      { date: '2026-12-25', name: 'Christmas', kind: 'festival' },
      { date: '2027-01-15', name: 'Makara Sankranti', kind: 'festival' },
      { date: '2027-01-26', name: 'Republic Day', kind: 'national' },
      { date: '2027-03-06', name: 'Maha Shivaratri', kind: 'festival' },
    ],
  },
}

/** The holidays a school in `state` starts the academic year `yearLabel` ("2026-27") with, by date. */
export function holidaysFor(state: string, yearLabel: string): HolidaySeed[] {
  const list = STATE_LISTS[state]
  if (list) return (list[yearLabel] ?? []).map((h) => ({ ...h }))
  // Only the year onboarding seeds has data: a later year's list is made by the year rollover (Prompt 34).
  if (yearLabel !== '2026-27') return []
  const startYear = Number(yearLabel.slice(0, 4))
  return [...nationalDays(startYear), ...(STATE_DAYS[state]?.(startYear) ?? [])].sort((a, b) =>
    a.date.localeCompare(b.date),
  )
}
