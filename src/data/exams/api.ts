// Calls for Prompt 25's API: this year's exams, a paper's marks, saving a draft, submitting for moderation, the marks
// sheet preview, Create exam and Open marks entry. The contract is shared/exams.ts; the server is
// server/src/routes/exams.ts. Writes carry an Idempotency-Key and the CSRF header (src/lib/api.ts).
import type { ApiExam, CreateExamBody, ExamList, MarkRowInput, MarksSheetPreview, PaperMarks } from '@shared/exams'
import { api, type ApiClient } from '@/lib/api'

const enc = encodeURIComponent

export function createExamsApi(client: ApiClient = api) {
  return {
    exams: () => client.get<ExamList>('/v1/exams'),
    paper: (paperId: string) => client.get<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/marks`),
    saveMarks: (paperId: string, rows: MarkRowInput[], idempotencyKey?: string) =>
      client.put<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/marks`, { rows }, { idempotencyKey }),
    submit: (paperId: string, rows: MarkRowInput[], idempotencyKey?: string) =>
      client.post<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/submit`, { rows }, { idempotencyKey }),
    previewSheet: (paperId: string, body: { fileName: string; contentBase64: string }) =>
      client.post<MarksSheetPreview>(`/v1/exam-papers/${enc(paperId)}/import-preview`, body),
    createExam: (body: CreateExamBody, idempotencyKey?: string) => client.post<ApiExam>('/v1/exams', body, { idempotencyKey }),
    openEntry: (examId: string) => client.post<ApiExam>(`/v1/exams/${enc(examId)}/open`, {}),
  }
}

export type ExamsApi = ReturnType<typeof createExamsApi>

export const examsApi: ExamsApi = createExamsApi()
