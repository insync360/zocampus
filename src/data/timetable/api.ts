// Calls for the timetable API (Prompt 12). The contract is shared/timetable.ts; the server is
// server/src/routes/timetable.ts. Writes carry an Idempotency-Key and the CSRF header (src/lib/api.ts).
import type {
  ApiSubjectTeacher,
  ApiSubstitution,
  CellsBody,
  CellsSaved,
  FreeTeacher,
  NewSubstitutionBody,
  NotifyResult,
  SchoolTimetable,
  SectionTimetable,
  SubjectTeacherBody,
  TeacherTimetable,
  TimetableSettingsBody,
} from '@shared/timetable'
import { api, type ApiClient } from '@/lib/api'

export interface Range {
  from: string
  to: string
}

export function createTimetableApi(client: ApiClient = api) {
  return {
    school: (range: Range) => client.get<SchoolTimetable>('/v1/timetable', { query: { ...range } }),
    section: (id: string, range: Range) => client.get<SectionTimetable>(`/v1/timetable/sections/${id}`, { query: { ...range } }),
    mine: (range: Range) => client.get<TeacherTimetable>('/v1/timetable/me', { query: { ...range } }),
    substitutions: (date: string) => client.get<ApiSubstitution[]>('/v1/timetable/substitutions', { query: { date } }),
    freeTeachers: (date: string, period: number, subjectId: string) =>
      client.get<FreeTeacher[]>('/v1/timetable/free-teachers', { query: { date, period, subjectId } }),
    saveCells: (body: CellsBody) => client.put<CellsSaved>('/v1/timetable/cells', body),
    setSubjectTeacher: (body: SubjectTeacherBody) => client.put<ApiSubjectTeacher | (Omit<ApiSubjectTeacher, 'teacherId'> & { teacherId: null })>('/v1/timetable/subject-teachers', body),
    saveSettings: (body: TimetableSettingsBody) => client.put<TimetableSettingsBody>('/v1/timetable/settings', body),
    assignSubstitute: (body: NewSubstitutionBody) => client.post<ApiSubstitution>('/v1/timetable/substitutions', body),
    removeSubstitute: (id: string) => client.delete<{ id: string }>(`/v1/timetable/substitutions/${id}`),
    notify: (date: string) => client.post<NotifyResult>('/v1/timetable/substitutions/notify', { date }),
  }
}

export type TimetableApi = ReturnType<typeof createTimetableApi>

export const timetableApi: TimetableApi = createTimetableApi()
