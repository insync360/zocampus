// Moved from src/data/people/api.ts (native app Phase 1): the web and the app call the API through the same factories.
// Calls for the people API (Prompt 9). The contract is shared/people.ts; the server is server/src/routes/students.ts
// and staff routes. Writes carry an Idempotency-Key and the CSRF header (shared/api/client.ts).
import {
  MAX_PAGE_LIMIT,
  type ApiDocument,
  type ApiSection,
  type ApiStaff,
  type ApiStudent,
  type ApiStudentHealth,
  type ApiStudentNote,
  type DocumentCompleteBody,
  type DocumentLink,
  type DocumentUploadBody,
  type DocumentUploadTicket,
  type EnrolmentChangeBody,
  type GuardianPatch,
  type HealthBody,
  type NewNoteBody,
  type NewStaffBody,
  type NewStudentBody,
  type Page,
  type StaffListQuery,
  type StaffPatch,
  type StudentListQuery,
  type StudentPatch,
} from '../../people'
import type { Query } from '../client'
import type { EndpointClient } from './client'

type Owner = 'students' | 'staff'

/** Every page of a list, MAX_PAGE_LIMIT at a time (a school's students fit in a few pages). */
export async function fetchAllPages<T>(
  load: (page: number, limit: number) => Promise<Page<T>>,
  limit = MAX_PAGE_LIMIT,
): Promise<T[]> {
  const items: T[] = []
  for (let page = 1; ; page++) {
    const result = await load(page, limit)
    items.push(...result.items)
    if (result.items.length < limit || items.length >= result.total) return items
  }
}

export function createPeopleApi(client: EndpointClient) {
  const documents = (owner: Owner) => ({
    list: (id: string) => client.get<ApiDocument[]>(`/v1/${owner}/${id}/documents`),
    requestUpload: (id: string, body: DocumentUploadBody) =>
      client.post<DocumentUploadTicket>(`/v1/${owner}/${id}/documents`, body),
    completeUpload: (id: string, docId: string, body: DocumentCompleteBody) =>
      client.post<ApiDocument>(`/v1/${owner}/${id}/documents/${docId}/complete`, body),
    downloadLink: (id: string, docId: string) =>
      client.get<DocumentLink>(`/v1/${owner}/${id}/documents/${docId}/download`),
  })

  return {
    sections: () => client.get<ApiSection[]>('/v1/sections'),

    students: (query: StudentListQuery = {}) =>
      client.get<Page<ApiStudent>>('/v1/students', { query: { ...query } as Query }),
    allStudents: (query: Omit<StudentListQuery, 'page' | 'limit'> = {}) =>
      fetchAllPages((page, limit) =>
        client.get<Page<ApiStudent>>('/v1/students', { query: { ...query, page, limit } as Query }),
      ),
    student: (id: string) => client.get<ApiStudent>(`/v1/students/${id}`),
    createStudent: (body: NewStudentBody, idempotencyKey?: string) =>
      client.post<ApiStudent>('/v1/students', body, { idempotencyKey }),
    updateStudent: (id: string, patch: StudentPatch) => client.patch<ApiStudent>(`/v1/students/${id}`, patch),
    changeEnrolment: (id: string, body: EnrolmentChangeBody) =>
      client.put<ApiStudent>(`/v1/students/${id}/enrolment`, body),
    updateGuardian: (id: string, patch: GuardianPatch) => client.patch<unknown>(`/v1/guardians/${id}`, patch),

    notes: (id: string) => client.get<ApiStudentNote[]>(`/v1/students/${id}/notes`),
    addNote: (id: string, body: NewNoteBody) => client.post<ApiStudentNote>(`/v1/students/${id}/notes`, body),
    health: (id: string) => client.get<ApiStudentHealth>(`/v1/students/${id}/health`),
    saveHealth: (id: string, body: HealthBody) => client.put<ApiStudentHealth>(`/v1/students/${id}/health`, body),
    studentDocuments: documents('students'),

    staffList: (query: StaffListQuery = {}) =>
      client.get<Page<ApiStaff>>('/v1/staff', { query: { ...query } as Query }),
    allStaff: (query: Omit<StaffListQuery, 'page' | 'limit'> = {}) =>
      fetchAllPages((page, limit) =>
        client.get<Page<ApiStaff>>('/v1/staff', { query: { ...query, page, limit } as Query }),
      ),
    staff: (id: string) => client.get<ApiStaff>(`/v1/staff/${id}`),
    createStaff: (body: NewStaffBody, idempotencyKey?: string) =>
      client.post<ApiStaff>('/v1/staff', body, { idempotencyKey }),
    updateStaff: (id: string, patch: StaffPatch) => client.patch<ApiStaff>(`/v1/staff/${id}`, patch),
    staffDocuments: documents('staff'),
  }
}

export type PeopleApi = ReturnType<typeof createPeopleApi>
