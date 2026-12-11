// API records → the app's shapes (src/mock/types.ts), so screens and selectors stay as they are. Pure functions;
// ids go through the bridge (demo school: mock ids; otherwise the API's).
import {
  formatIndianPhone,
  type ApiDocument,
  type ApiSection,
  type ApiStaff,
  type ApiStudent,
  type ApiStudentHealth,
  type ApiStudentNote,
  type EmploymentTypeName,
  type SectionRef,
  type StaffStatus,
} from '@shared/people'
import type { EmploymentStatus, EmploymentType, Gender, Guardian, Language, Section, StaffDocumentFile, StudentDocument, StudentHealth, StudentNote } from '@/mock/types'
import { blankHealth } from '@/mock/data/studentRecords'
import type { IdPair, StaffBundle, StaffCore, StaffProfileCore, StudentBundle, StudentCore } from '@/store/peopleCache'
import type { Bridge } from './bridge'

const LANGUAGES: readonly Language[] = ['en', 'hi', 'kn', 'te']

export const EMPLOYMENT_TYPE_LABEL: Record<EmploymentTypeName, EmploymentType> = { permanent: 'Permanent', probation: 'Probation', contract: 'Contract' }
/** The app has no "left" state: people who left show as on notice with their last day (lists leave them out). */
export const STAFF_STATUS_LABEL: Record<StaffStatus, EmploymentStatus> = { active: 'Active', on_probation: 'On probation', notice_period: 'Notice period', left: 'Notice period' }

/** An ISO timestamp → the IST calendar day ("2026-09-10"). */
export function istDay(timestamp: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(timestamp))
}

export function sectionFrom(ref: SectionRef | ApiSection, bridge: Bridge, staffAppId: (apiId: string) => string = (id) => id): Section {
  const full = ref as Partial<ApiSection>
  return {
    id: bridge.section(ref),
    className: ref.className,
    sectionName: ref.sectionName,
    classTeacherId: full.classTeacherId ? staffAppId(full.classTeacherId) : '',
    room: full.room ?? '',
  }
}

export function studentBundle(list: ApiStudent[], bridge: Bridge): StudentBundle {
  const students: StudentCore[] = []
  const guardians = new Map<string, Guardian>()
  const sections = new Map<string, Section>()
  const ids: IdPair[] = []
  for (const s of list) {
    const id = bridge.student(s.id, s.admissionNo)
    ids.push({ appId: id, apiId: s.id })
    let sectionId = ''
    if (s.enrolment) {
      const section = sectionFrom(s.enrolment.section, bridge)
      sectionId = section.id
      if (!sections.has(section.id)) sections.set(section.id, section)
      ids.push({ appId: section.id, apiId: s.enrolment.section.id })
    }
    const guardianIds: string[] = []
    for (const g of s.guardians) {
      const gid = bridge.guardian(g, id)
      guardianIds.push(gid)
      ids.push({ appId: gid, apiId: g.id })
      guardians.set(gid, {
        id: gid,
        name: g.name,
        relation: g.relation,
        // Hidden by the guardian_phones field rule: empty, never the mock's number.
        phone: g.phone ? formatIndianPhone(g.phone) : '',
        email: g.email ?? undefined,
        language: (LANGUAGES as readonly string[]).includes(g.language) ? (g.language as Language) : 'en',
        hasWhatsApp: g.hasWhatsapp,
      })
    }
    students.push({
      id,
      admissionNo: s.admissionNo,
      firstName: s.firstName,
      lastName: s.lastName ?? '',
      sectionId,
      rollNo: s.enrolment?.rollNo ?? 0,
      dob: s.dob,
      // The app's type has M and F; "O" is shown as stored.
      gender: s.gender as Gender,
      house: s.house ?? '',
      guardianIds,
      apaarId: s.apaarId ?? '',
      lastNoteOn: s.lastNoteOn ?? undefined,
      status: s.status,
    })
  }
  return { students, guardians: [...guardians.values()], sections: [...sections.values()], ids }
}

export function sectionsBundle(list: ApiSection[], bridge: Bridge, staffAppId?: (apiId: string) => string): { sections: Section[]; ids: IdPair[] } {
  const sections = list.map((s) => sectionFrom(s, bridge, staffAppId))
  return { sections, ids: list.map((s, i) => ({ appId: sections[i]!.id, apiId: s.id })) }
}

/** `known` maps API ids already in the cache to app ids (for reportingTo across pages). */
export function staffBundle(list: ApiStaff[], bridge: Bridge, known: Record<string, string> = {}): StaffBundle {
  const ids: IdPair[] = list.map((s) => ({ appId: bridge.staff(s.id, s.employeeId), apiId: s.id }))
  const appIdOf = new Map<string, string>([...Object.entries(known), ...ids.map((p) => [p.apiId, p.appId] as const)])
  const staff: StaffCore[] = []
  const profiles: StaffProfileCore[] = []
  list.forEach((s, i) => {
    const id = ids[i]!.appId
    const classTeacherOf = s.classTeacherOf.map((ref) => {
      const sid = bridge.section(ref)
      ids.push({ appId: sid, apiId: ref.id })
      return sid
    })
    staff.push({
      id,
      employeeId: s.employeeId,
      name: s.name,
      type: s.staffType === 'non_teaching' ? 'non-teaching' : 'teaching',
      department: s.department ?? '',
      designation: s.designation ?? '',
      joiningDate: s.joiningDate,
      basic: typeof s.basicPayPaise === 'number' ? s.basicPayPaise / 100 : undefined,
      classTeacherOf,
    })
    profiles.push({
      staffId: id,
      employmentType: EMPLOYMENT_TYPE_LABEL[s.employmentType],
      status: STAFF_STATUS_LABEL[s.status],
      phone: s.phone ? formatIndianPhone(s.phone) : '',
      email: s.email ?? '',
      qualification: s.qualification ?? '',
      reportingTo: s.reportingToId ? (appIdOf.get(s.reportingToId) ?? s.reportingToId) : undefined,
      lastDay: s.lastWorkingDay ?? undefined,
    })
  })
  return { staff, profiles, ids }
}

export const noteFrom = (n: ApiStudentNote, studentId: string): StudentNote => ({
  id: n.id,
  studentId,
  date: n.date,
  kind: n.kind,
  category: n.category,
  text: n.text,
  by: n.by,
})

/** A health file; parts the role may not see (health_notes) or nobody recorded yet read as "Not recorded". */
export function healthFrom(h: ApiStudentHealth, studentId: string): StudentHealth {
  const blank = blankHealth(studentId)
  return {
    studentId,
    // Hidden (no health_notes) or never recorded (empty): "Not recorded".
    bloodGroup: h.bloodGroup || blank.bloodGroup,
    allergies: h.allergies || blank.allergies,
    measurements: h.measurements?.length ? h.measurements : blank.measurements,
    emergencyContact: h.emergencyContact
      ? { name: h.emergencyContact.name, relation: h.emergencyContact.relation, phone: h.emergencyContact.phone ? formatIndianPhone(h.emergencyContact.phone) : '' }
      : blank.emergencyContact,
  }
}

export const studentDocumentFrom = (d: ApiDocument, studentId: string): StudentDocument => ({
  id: d.id,
  studentId,
  name: d.docType,
  fileName: d.fileName,
  uploadedOn: d.uploadedAt ? istDay(d.uploadedAt) : undefined,
  masked: d.maskedValue ?? undefined,
})

export const staffDocumentFrom = (d: ApiDocument, staffId: string): StaffDocumentFile => ({
  id: d.id,
  staffId,
  name: d.docType,
  fileName: d.fileName,
  uploadedOn: d.uploadedAt ? istDay(d.uploadedAt) : undefined,
  masked: d.maskedValue ?? undefined,
})
