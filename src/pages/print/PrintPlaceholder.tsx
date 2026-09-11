import { useNavigate, useParams } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { school, sectionLabel } from '@/mock'
import { useDataStore } from '@/store'
import { EmptyState } from '@/components/app'

/** Stand-in for printable pages (/print/...) until the polish phase builds the print layouts. */
export default function PrintPlaceholder({ kind }: { kind: 'timetable' | 'receipt' }) {
  const { sectionId = '', id = '' } = useParams()
  const payments = useDataStore((s) => s.payments)
  const navigate = useNavigate()

  const title =
    kind === 'timetable'
      ? `Printable timetable for ${sectionLabel(sectionId)}`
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
