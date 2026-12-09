// Moved from src/data/exams/api.ts (native app Phase 1): the web and the app call the API through the same factories.
// Calls for the exams API. Prompt 25: this year's exams, a paper's marks, saving a draft, submitting for moderation, the
// marks sheet preview, Create exam and Open marks entry (shared/exams.ts; server/src/routes/exams.ts). Prompt 26: the
// exam cell's moderation edits, approve, send back, reopen, Approve all and Publish (routes/exam-moderation.ts), and a
// student's results, a class's report cards, the analysis, a card's notes and a reissue (shared/report-cards.ts;
// routes/report-cards.ts). Writes carry an Idempotency-Key and the CSRF header (shared/api/client.ts).
import type {
  ApiExam,
  CreateExamBody,
  ExamList,
  MarkRowInput,
  MarksSheetPreview,
  ModerateMarksBody,
  PaperMarks,
  PublishResult,
} from '../../exams'
import type {
  ExamAnalysis,
  ReissueResult,
  ReportCardNote,
  ReportCardNoteBody,
  SectionReportCards,
  StudentResults,
} from '../../report-cards'
import type { EndpointClient } from './client'

const enc = encodeURIComponent

export function createExamsApi(client: EndpointClient) {
  return {
    exams: () => client.get<ExamList>('/v1/exams'),
    paper: (paperId: string) => client.get<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/marks`),
    saveMarks: (paperId: string, rows: MarkRowInput[], idempotencyKey?: string) =>
      client.put<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/marks`, { rows }, { idempotencyKey }),
    submit: (paperId: string, rows: MarkRowInput[], idempotencyKey?: string) =>
      client.post<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/submit`, { rows }, { idempotencyKey }),
    previewSheet: (paperId: string, body: { fileName: string; contentBase64: string }) =>
      client.post<MarksSheetPreview>(`/v1/exam-papers/${enc(paperId)}/import-preview`, body),
    createExam: (body: CreateExamBody, idempotencyKey?: string) =>
      client.post<ApiExam>('/v1/exams', body, { idempotencyKey }),
    openEntry: (examId: string) => client.post<ApiExam>(`/v1/exams/${enc(examId)}/open`, {}),
    // Prompt 26: moderation and publishing.
    moderate: (paperId: string, body: ModerateMarksBody, idempotencyKey?: string) =>
      client.put<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/moderation`, body, { idempotencyKey }),
    approve: (paperId: string, idempotencyKey?: string) =>
      client.post<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/approve`, {}, { idempotencyKey }),
    sendBack: (paperId: string, reason?: string, idempotencyKey?: string) =>
      client.post<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/send-back`, reason ? { reason } : {}, {
        idempotencyKey,
      }),
    reopen: (paperId: string, idempotencyKey?: string) =>
      client.post<PaperMarks>(`/v1/exam-papers/${enc(paperId)}/reopen`, {}, { idempotencyKey }),
    approveAll: (examId: string, paperIds: string[], idempotencyKey?: string) =>
      client.post<{ exam: ApiExam; approved: number }>(
        `/v1/exams/${enc(examId)}/approve-all`,
        { paperIds },
        { idempotencyKey },
      ),
    publish: (examId: string, idempotencyKey?: string) =>
      client.post<PublishResult>(`/v1/exams/${enc(examId)}/publish`, {}, { idempotencyKey }),
    // Prompt 26: results and report cards.
    studentResults: (studentId: string) => client.get<StudentResults>(`/v1/students/${enc(studentId)}/results`),
    sectionCards: (examId: string, sectionId: string) =>
      client.get<SectionReportCards>(`/v1/exams/${enc(examId)}/report-cards?sectionId=${enc(sectionId)}`),
    analysis: (examId: string) => client.get<ExamAnalysis>(`/v1/exams/${enc(examId)}/analysis`),
    saveNote: (examId: string, studentId: string, body: ReportCardNoteBody, idempotencyKey?: string) =>
      client.put<ReportCardNote>(`/v1/exams/${enc(examId)}/report-card-notes/${enc(studentId)}`, body, {
        idempotencyKey,
      }),
    reissue: (examId: string, studentIds: string[], reason: string, idempotencyKey?: string) =>
      client.post<ReissueResult>(
        `/v1/exams/${enc(examId)}/report-cards/reissue`,
        { studentIds, reason },
        { idempotencyKey },
      ),
  }
}

export type ExamsApi = ReturnType<typeof createExamsApi>
