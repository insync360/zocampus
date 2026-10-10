import { useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { useT } from '@/i18n'
import { fullName, getReportCard, getReportCardRoster, getStudentsBySection, sectionLabel } from '@/mock'
import { LoadGate } from '@/data/LoadGate'
import { combineLoaders } from '@/data/loader'
import { useExamsLoader } from '@/data/exams/loaders'
import { useSectionCardsLoader, useStudentResultsLoader } from '@/data/exams/results-loaders'
import { useChildrenLoader } from '@/data/people/loaders'
import type { ReportCardView } from '@/data/exams/results-read'
import { useDataSource } from '@/data/source'
import { useLiveData } from '@/store'
import { Button } from '@/components/ui/button'
import { ReportCardSheet } from '@/pages/admin/academics/ReportCardDialog'
import { NothingToPrint, PrintPage } from './printUi'

/**
 * /print/report-card/:studentId/:examId — the CBSE-style report card the exam cell previews, one A4 page.
 * The sheet is the same component the preview dialog renders, so preview and paper match. "Print run" (or `?class=1`)
 * prints every classmate's card, one per page. An official school document, so its wording stays English.
 *
 * In a signed-in session (Prompt 26) the cards are the API's frozen ones. Staff arrive from the exam cell's preview
 * with `?section=`, which loads the whole class's cards (the print run). A parent arrives from the Marks tab with no
 * class: only their own child's published card loads, and there is no class to print.
 */
export default function PrintReportCard() {
  const { studentId = '', examId = '' } = useParams()
  const [params] = useSearchParams()
  const section = params.get('section') ?? ''
  // This page stands outside the app shell, so after a reload it first learns who the ids in its address are: a
  // parent's children, or (for staff) the exams with their classes. Then the cards themselves.
  const children = useChildrenLoader()
  const exams = useExamsLoader(Boolean(section))
  const known = section ? exams.status === 'success' : children.status === 'success'
  const cards = combineLoaders(
    useSectionCardsLoader(examId, section, Boolean(section) && known),
    useStudentResultsLoader(studentId, !section && known),
  )
  const loader = known ? cards : combineLoaders(children, exams)
  return (
    <LoadGate loader={loader}>
      <PrintReportCardPage studentId={studentId} examId={examId} section={section} wholeClassAtFirst={params.get('class') === '1'} />
    </LoadGate>
  )
}

function PrintReportCardPage({ studentId, examId, section, wholeClassAtFirst }: { studentId: string; examId: string; section: string; wholeClassAtFirst: boolean }) {
  useLiveData()
  const t = useT('print')
  const api = useDataSource() === 'api'
  const [wholeClass, setWholeClass] = useState(wholeClassAtFirst)
  const card = getReportCard(studentId, examId)

  if (!card) return <NothingToPrint description={t('missing.reportCard')} />

  // The card's own exam (a frozen card names it), and the class to print: the loaded class's cards in a signed-in
  // session (none for a parent), the mock's class otherwise.
  const exam = card.result.exam
  const roster = api ? (section ? getReportCardRoster(examId, section) : []) : getStudentsBySection(card.student.sectionId)
  const canPrintClass = roster.length > 1
  const all = wholeClass && canPrintClass
  const cards = all ? roster.map((s) => getReportCard(s.id, examId)).filter((c): c is ReportCardView => Boolean(c)) : [card]
  const label = card.classLabel ?? sectionLabel(card.student.sectionId)

  return (
    <PrintPage
      docTitle={all ? `Report cards · ${label} · ${exam.name}` : `Report card · ${fullName(card.student)}`}
      title={all ? `Report cards · ${label} · ${exam.name} · ${cards.length} students` : `Report card · ${fullName(card.student)} · ${exam.name}`}
      actions={
        canPrintClass ? (
          <Button variant="outline" onClick={() => setWholeClass((v) => !v)}>
            {all ? `Only ${card.student.firstName}` : `Print run · whole class (${roster.length})`}
          </Button>
        ) : undefined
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
