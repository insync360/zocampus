import { useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { useT } from '@/i18n'
import { fullName, getReportCard, getStudentsBySection, sectionLabel } from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { Button } from '@/components/ui/button'
import { ReportCardSheet } from '@/pages/admin/academics/ReportCardDialog'
import { NothingToPrint, PrintPage } from './printUi'

/**
 * /print/report-card/:studentId/:examId — the CBSE-style report card the exam cell previews, one A4 page.
 * The sheet is the same component the preview dialog renders, so preview and paper match. "Print run" (or `?class=1`)
 * prints every classmate's card, one per page. An official school document, so its wording stays English.
 */
export default function PrintReportCard() {
  useLiveData()
  const { studentId = '', examId = '' } = useParams()
  const [params] = useSearchParams()
  const t = useT('print')
  const [wholeClass, setWholeClass] = useState(params.get('class') === '1')
  const exam = useDataStore((s) => s.exams.find((e) => e.id === examId))
  const card = getReportCard(studentId, examId)

  if (!card || !exam) return <NothingToPrint description={t('missing.reportCard')} />

  const roster = getStudentsBySection(card.student.sectionId)
  const cards = wholeClass ? roster.map((s) => getReportCard(s.id, examId)).filter((c): c is NonNullable<typeof card> => Boolean(c)) : [card]
  const label = sectionLabel(card.student.sectionId)

  return (
    <PrintPage
      docTitle={wholeClass ? `Report cards · ${label} · ${exam.name}` : `Report card · ${fullName(card.student)}`}
      title={wholeClass ? `Report cards · ${label} · ${exam.name} · ${cards.length} students` : `Report card · ${fullName(card.student)} · ${exam.name}`}
      actions={
        <Button variant="outline" onClick={() => setWholeClass((v) => !v)}>
          {wholeClass ? `Only ${card.student.firstName}` : `Print run · whole class (${roster.length})`}
        </Button>
      }
    >
      {/* One card per page: the sheet drops its preview framing, and each card but the last breaks the page. */}
      <div className="flex flex-col gap-8 print:gap-0">
        {cards.map((c) => (
          <div key={c.student.id} className="break-after-page last:break-after-auto">
            <ReportCardSheet card={c} exam={exam} className="aspect-auto p-0 shadow-none ring-0" />
          </div>
        ))}
      </div>
    </PrintPage>
  )
}
