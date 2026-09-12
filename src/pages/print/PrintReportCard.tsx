import { useParams } from 'react-router-dom'
import { useT } from '@/i18n'
import { fullName, getReportCard } from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { ReportCardSheet } from '@/pages/admin/academics/ReportCardDialog'
import { NothingToPrint, PrintPage } from './printUi'

/**
 * /print/report-card/:studentId/:examId — the CBSE-style report card the exam cell previews, on one A4 page.
 * The sheet itself is the same component the preview dialog renders, so preview and paper match.
 * An official school document, so its wording stays English like the rest of the console.
 */
export default function PrintReportCard() {
  useLiveData()
  const { studentId = '', examId = '' } = useParams()
  const t = useT('print')
  const exam = useDataStore((s) => s.exams.find((e) => e.id === examId))
  const card = getReportCard(studentId, examId)

  if (!card || !exam) return <NothingToPrint description={t('missing.reportCard')} />

  return (
    <PrintPage docTitle={`Report card · ${fullName(card.student)}`} title={`Report card · ${fullName(card.student)} · ${exam.name}`}>
      <ReportCardSheet card={card} exam={exam} className="aspect-auto p-0 shadow-none ring-0" />
    </PrintPage>
  )
}
