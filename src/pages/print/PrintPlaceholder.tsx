import { useNavigate, useParams } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { formatMonthYear } from '@/lib/format'
import { fullName, getPayslip, getStudent, school, sectionLabel } from '@/mock'
import { useDataStore } from '@/store'
import { EmptyState } from '@/components/app'

/** Stand-in for printable pages (/print/...) until the polish phase builds the print layouts. */
export default function PrintPlaceholder({ kind }: { kind: 'timetable' | 'receipt' | 'payslip' | 'certificate' | 'register' | 'report-card' }) {
  const { sectionId = '', id = '', month = '', studentId = '', examId = '' } = useParams()
  const payments = useDataStore((s) => s.payments)
  const certificates = useDataStore((s) => s.certificatesIssued)
  const exams = useDataStore((s) => s.exams)
  const navigate = useNavigate()
  const payslip = kind === 'payslip' ? getPayslip(id) : undefined
  const student = kind === 'report-card' ? getStudent(studentId) : undefined

  const title =
    kind === 'timetable'
      ? `Printable timetable for ${sectionLabel(sectionId)}`
      : kind === 'payslip'
        ? `Printable payslip${payslip ? ` for ${formatMonthYear(payslip.month)}` : ` ${id}`}`
        : kind === 'certificate'
          ? `Printable certificate ${certificates.find((c) => c.id === id)?.serial ?? id}`
          : kind === 'register'
            ? `Printable attendance register for ${sectionLabel(sectionId)} · ${/^\d{4}-\d{2}$/.test(month) ? formatMonthYear(month) : month}`
            : kind === 'report-card'
              ? `Printable report card for ${student ? fullName(student) : studentId} · ${exams.find((e) => e.id === examId)?.name ?? examId}`
              : `Printable receipt ${payments.find((p) => p.id === id)?.receiptNo ?? id}`

  return (
    <div className="min-h-screen bg-paper px-6 py-16">
      <div className="mx-auto max-w-xl">
        <p className="mb-4 text-center text-sm text-ink3">{school.name}</p>
        <EmptyState
          icon={Printer}
          title={title}
          description="The print layout is built in the polish phase."
          action={{ label: 'Back', onClick: () => navigate(-1) }}
        />
      </div>
    </div>
  )
}
