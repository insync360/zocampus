// What the '@/mock' selectors read in an API session for exams and marks (Prompt 25). Plain reads of the exams cache
// (src/store/examsCache.ts); the selectors decide when the cache is the answer.
import { paperKey, useExamsCache } from '@/store/examsCache'

const cache = () => useExamsCache.getState()

export const examsLoaded = () => cache().examsLoaded
export const cachedExams = () => cache().exams
export const cachedExam = (id: string) => cache().exams.find((e) => e.id === id)
export const cachedExamMeta = (id: string) => cache().examMeta[id]
export const cachedPaper = (examId: string, sectionId: string, subjectId: string) =>
  cache().papers[paperKey(examId, sectionId, subjectId)]
export const cachedPapersOf = (examId: string) => Object.values(cache().papers).filter((p) => p.examId === examId)
export const cachedPaperMarks = (examId: string, sectionId: string, subjectId: string) =>
  cache().paperMarks[paperKey(examId, sectionId, subjectId)]
export const cachedExamSection = (id: string) => cache().sections[id]
export const cachedExamSubject = (id: string) => cache().subjects[id]
/** The name of a staff member an exams response named (who submitted, approved, sent back or moderated a paper). */
export const cachedExamStaffName = (id: string) => cache().staffNames[id]
/** The server's day the exams were listed on (the demo school's fixed day). */
export const cachedExamsToday = () => cache().today
/** The school's grading scheme, once a load has said. */
export const cachedGradingScheme = () => cache().gradingScheme
/** The app's id for an id the API named (an exam in a notification's link): the same id unless the demo bridge renamed it. */
export const examAppIdOf = (apiId: string) => cache().appId[apiId] ?? apiId
/** The API's id for an exam the cache has seen (bridged demo exams have the mock's ids). */
export const examApiIdOf = (examAppId: string) => cache().examMeta[examAppId]?.apiId
