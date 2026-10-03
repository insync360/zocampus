// The people store actions as API mutations (Prompt 9). Same names as the mock store's actions (addStudent,
// updateStudent, updateGuardian, addStudentNote, updateStudentHealth, addStudentDocument, addStaff,
// addStaffDocumentFile), but async: in an API session each one calls the API, puts the answer in the people cache and
// invalidates the queries it affects; in a mock session it runs the store action, as before.
//
// Fields owned by modules still on the mock (transport route, salary structure, subjects taught) are kept the old way:
// on the mock store's record for people the mock knows, or as cache extras for people added through the API.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { DOCUMENT_CONTENT_TYPES, toE164, type DocumentUploadBody, type HealthBody, type StudentPatch } from '@shared/people'
import { newIdempotencyKey } from '@/lib/api'
import type { Guardian, NewStaffInput, NewStudentInput, Staff, StaffDocumentFile, Student, StudentDocument, StudentHealth, StudentNote } from '@/mock/types'
import { blankHealth } from '@/mock/data/studentRecords'
import { useDataStore } from '@/store/data'
import { useSession } from '@/store/session'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { bridgeFor } from './bridge'
import { peopleApi, putFile, type PeopleApi } from './api'
import { loadCache, peopleKeys } from './loaders'
import { healthFrom, noteFrom, staffBundle, staffDocumentFrom, studentBundle, studentDocumentFrom } from './normalize'
import { apiIdOf, cachedStaff, cachedStudent } from './read'

export interface WriteOptions {
  /** Reuse one key for every retry of the same submission, so a lost response can't add the record twice. */
  idempotencyKey?: string
}

export interface PeopleActions {
  addStudent: (input: NewStudentInput, options?: WriteOptions) => Promise<Student>
  updateStudent: (id: string, patch: Partial<Student>) => Promise<void>
  updateGuardian: (id: string, patch: Partial<Guardian>) => Promise<void>
  addStudentNote: (note: Omit<StudentNote, 'id'>) => Promise<void>
  updateStudentHealth: (studentId: string, patch: Partial<Omit<StudentHealth, 'studentId'>>) => Promise<void>
  /** In an API session the file is uploaded to storage; the mock only records the name. */
  addStudentDocument: (doc: Omit<StudentDocument, 'id'>, file?: File) => Promise<void>
  addStaff: (input: NewStaffInput, options?: WriteOptions) => Promise<Staff>
  addStaffDocumentFile: (doc: Omit<StaffDocumentFile, 'id'>, file?: File) => Promise<void>
  /** A signed link to an uploaded file (API session), or null (mock: there are no files). */
  documentLink: (owner: 'students' | 'staff', ownerId: string, docId: string) => Promise<string | null>
}

/** A record the API doesn't know (or the page is out of date). */
export class NotOnSchoolOsError extends Error {
  override name = 'NotOnSchoolOsError'
}

const STUDENT_CORE_KEYS = ['firstName', 'lastName', 'dob', 'gender', 'house', 'apaarId', 'rollNo'] as const
const STUDENT_MODULE_KEYS = ['routeId', 'stopName'] as const

const CONTENT_TYPE_BY_EXTENSION: Record<string, (typeof DOCUMENT_CONTENT_TYPES)[number]> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }

export function contentTypeOf(file: Pick<File, 'name' | 'type'>): (typeof DOCUMENT_CONTENT_TYPES)[number] | null {
  if ((DOCUMENT_CONTENT_TYPES as readonly string[]).includes(file.type)) return file.type as (typeof DOCUMENT_CONTENT_TYPES)[number]
  return CONTENT_TYPE_BY_EXTENSION[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? null
}

function need(id: string | undefined, what: string): string {
  if (!id) throw new NotOnSchoolOsError(`This ${what} isn't on School OS. Reload the page and try again.`)
  return id
}

function mockActions(): PeopleActions {
  const store = () => useDataStore.getState()
  return {
    addStudent: async (input) => store().addStudent(input),
    updateStudent: async (id, patch) => store().updateStudent(id, patch),
    updateGuardian: async (id, patch) => store().updateGuardian(id, patch),
    addStudentNote: async (note) => store().addStudentNote(note),
    updateStudentHealth: async (studentId, patch) => store().updateStudentHealth(studentId, patch),
    addStudentDocument: async (doc) => store().addStudentDocument(doc),
    addStaff: async (input) => store().addStaff(input),
    addStaffDocumentFile: async (doc) => store().addStaffDocumentFile(doc),
    documentLink: async () => null,
  }
}

export function apiActions(api: PeopleApi = peopleApi, client: QueryClient = appQueryClient): PeopleActions {
  const bridge = () => bridgeFor(useSession.getState().school?.subdomain)
  const refreshStudents = (apiId?: string) =>
    Promise.all([client.invalidateQueries({ queryKey: peopleKeys.students }), apiId ? client.invalidateQueries({ queryKey: peopleKeys.student(apiId) }) : null])
  const refreshStaff = (apiId?: string) =>
    Promise.all([client.invalidateQueries({ queryKey: peopleKeys.staffList }), apiId ? client.invalidateQueries({ queryKey: peopleKeys.staff(apiId) }) : null])

  async function upload(owner: 'students' | 'staff', ownerApiId: string, doc: { name: string; masked?: string }, file: File) {
    const contentType = contentTypeOf(file)
    if (!contentType) throw new Error('Upload a PDF, JPG or PNG file.')
    const body: DocumentUploadBody = { docType: doc.name, fileName: file.name, contentType, sizeBytes: file.size, ...(doc.masked ? { maskedValue: doc.masked } : {}) }
    const docs = owner === 'students' ? api.studentDocuments : api.staffDocuments
    const ticket = await docs.requestUpload(ownerApiId, body)
    await putFile(ticket, file)
    await docs.completeUpload(ownerApiId, ticket.document.id, { ...body, uploadId: ticket.upload.uploadId })
    return docs.list(ownerApiId)
  }

  return {
    async addStudent(input, options = {}) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      const sectionId = need(apiIdOf(input.sectionId), 'section')
      const created = await api.createStudent(
        {
          ...(input.admissionNo ? { admissionNo: input.admissionNo } : {}),
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim() || undefined,
          dob: input.dob,
          gender: input.gender,
          house: input.house || undefined,
          apaarId: input.apaarId || undefined,
          sectionId,
          guardians: input.guardians.map((g) => ({ name: g.name, relation: g.relation, phone: g.phone, email: g.email, language: g.language, hasWhatsapp: g.hasWhatsApp })),
        },
        options.idempotencyKey ?? newIdempotencyKey(),
      )
      const bundle = studentBundle([created], bridge())
      const id = bundle.students[0]!.id
      cache().ingestStudents(bundle)
      cache().markNewStudent(id)
      if (input.routeId) cache().setStudentExtras(id, { routeId: input.routeId, stopName: input.stopName })
      await refreshStudents()
      return cachedStudent(id)!
    },

    async updateStudent(id, patch) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      const apiId = need(apiIdOf(id), 'student')
      const body: StudentPatch = {}
      const current = cachedStudent(id)
      for (const key of STUDENT_CORE_KEYS) {
        // Only what changed: an unplaced student's roll number (0 here) must not be sent back.
        if (patch[key] === undefined || (current && patch[key] === current[key])) continue
        if (key === 'lastName' || key === 'house' || key === 'apaarId') body[key] = (patch[key] as string) || null
        else Object.assign(body, { [key]: patch[key] })
      }
      // Transport is still on the mock (Operations moves later).
      if (STUDENT_MODULE_KEYS.some((k) => k in patch)) {
        const moduleFields = { routeId: patch.routeId, stopName: patch.stopName }
        if (useDataStore.getState().students.some((s) => s.id === id)) useDataStore.getState().updateStudent(id, moduleFields)
        else cache().setStudentExtras(id, moduleFields)
      }
      if (Object.keys(body).length) {
        const updated = await api.updateStudent(apiId, body)
        cache().ingestStudents(studentBundle([updated], bridge()))
      }
      await refreshStudents(apiId)
    },

    async updateGuardian(id, patch) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      const apiId = need(apiIdOf(id), 'guardian')
      // Only what changed: a role without guardian_phones sees no phone or email, and the API refuses writes to them.
      const before = cache().guardians[id]
      const changed = <K extends keyof Guardian>(k: K) => k in patch && (!before || (patch[k] ?? undefined) !== (before[k] ?? undefined))
      const phone = changed('phone') && patch.phone ? toE164(patch.phone) : undefined
      if (changed('phone') && !phone) throw new Error('Enter a 10-digit mobile number.')
      const body = {
        ...(changed('name') && { name: patch.name }),
        ...(changed('relation') && { relation: patch.relation }),
        ...(phone && { phone }),
        ...(changed('email') && { email: patch.email ?? null }),
        ...(changed('language') && { language: patch.language }),
        ...(changed('hasWhatsApp') && { hasWhatsapp: patch.hasWhatsApp }),
      }
      if (Object.keys(body).length) await api.updateGuardian(apiId, body)
      const current = cache().guardians[id]
      if (current) cache().ingestStudents({ students: [], guardians: [{ ...current, ...patch }], sections: [], ids: [] })
      await refreshStudents()
    },

    async addStudentNote(note) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      const apiId = need(apiIdOf(note.studentId), 'student')
      const created = await api.addNote(apiId, { kind: note.kind, category: note.category, text: note.text, date: note.date })
      cache().setNotes(note.studentId, [noteFrom(created, note.studentId), ...(cache().notes[note.studentId] ?? [])])
      await refreshStudents(apiId)
    },

    async updateStudentHealth(studentId, patch) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      const apiId = need(apiIdOf(studentId), 'student')
      const current = cache().health[studentId] ?? blankHealth(studentId)
      const next = { ...current, ...patch }
      const body: HealthBody = {}
      if (patch.bloodGroup !== undefined) body.bloodGroup = next.bloodGroup
      if (patch.allergies !== undefined) body.allergies = next.allergies
      if (patch.measurements !== undefined) body.measurements = next.measurements
      if (patch.emergencyContact !== undefined) {
        const { name, relation, phone } = next.emergencyContact
        // The phone only when it changed: a role without guardian_phones never sees it, and leaving it out keeps it.
        const phoneChanged = phone !== current.emergencyContact.phone
        const e164 = phoneChanged && phone ? toE164(phone) : null
        if (phoneChanged && phone && !e164) throw new Error('Enter a 10-digit mobile number.')
        // Changed to empty clears it (null); unchanged is left out (kept).
        body.emergencyContact = { name, relation, ...(e164 ? { phone: e164 } : phoneChanged ? { phone: null } : {}) }
      }
      const saved = await api.saveHealth(apiId, body)
      cache().setHealth(studentId, healthFrom(saved, studentId))
      await client.invalidateQueries({ queryKey: peopleKeys.student(apiId) })
    },

    async addStudentDocument(doc, file) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      if (!file) throw new Error('Choose a file to upload.')
      const apiId = need(apiIdOf(doc.studentId), 'student')
      const docs = await upload('students', apiId, doc, file)
      cache().setDocuments(doc.studentId, docs.map((d) => studentDocumentFrom(d, doc.studentId)))
      await client.invalidateQueries({ queryKey: peopleKeys.student(apiId) })
    },

    async addStaff(input, options = {}) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      const created = await api.createStaff(
        {
          name: input.name.trim(),
          staffType: input.type === 'non-teaching' ? 'non_teaching' : 'teaching',
          department: input.department || undefined,
          designation: input.designation.trim() || undefined,
          phone: input.phone || undefined,
          email: input.email || undefined,
          qualification: input.qualification || undefined,
          joiningDate: input.joiningDate,
          employmentType: input.employmentType.toLowerCase() as 'permanent' | 'probation' | 'contract',
          ...(input.reportingTo && apiIdOf(input.reportingTo) ? { reportingToId: apiIdOf(input.reportingTo) } : {}),
          // Pay only for a role that may see it (the salaries field rule); the API refuses it otherwise.
          ...(useSession.getState().permissions?.fields.salaries === true && { basicPayPaise: Math.round(input.salary.basic * 100) }),
        },
        options.idempotencyKey ?? newIdempotencyKey(),
      )
      const bundle = staffBundle([created], bridge(), cache().appId)
      const id = bundle.staff[0]!.id
      cache().ingestStaff(bundle)
      cache().markNewStaff(id)
      // Subjects, sections and the salary structure belong to the timetable and payroll, still on the mock.
      cache().setStaffExtras(id, { subjectIds: input.subjectIds, sectionIds: input.sectionIds, salary: input.salary, attendancePct: 0 })
      await refreshStaff()
      return cachedStaff(id)!
    },

    async addStaffDocumentFile(doc, file) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      if (!file) throw new Error('Choose a file to upload.')
      const apiId = need(apiIdOf(doc.staffId), 'staff member')
      const docs = await upload('staff', apiId, doc, file)
      cache().setStaffDocuments(doc.staffId, docs.map((d) => staffDocumentFrom(d, doc.staffId)))
      await client.invalidateQueries({ queryKey: peopleKeys.staff(apiId) })
    },

    async documentLink(owner, ownerId, docId) {
      const apiId = need(apiIdOf(ownerId), owner === 'students' ? 'student' : 'staff member')
      const docs = owner === 'students' ? api.studentDocuments : api.staffDocuments
      return (await docs.downloadLink(apiId, docId)).url
    },
  }
}

export function peopleActions(source: DataSource): PeopleActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The people actions for the current session's data source. */
export function usePeopleActions(): PeopleActions {
  const source = useDataSource()
  return useMemo(() => peopleActions(source), [source])
}

/** A failed action's message for a toast. */
export function actionErrorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.'
}
