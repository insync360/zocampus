import { useNavigate, useParams } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { school, sectionLabel } from '@/mock'
import { EmptyState } from '@/components/app'

/** Stand-in for printable pages (/print/...) until the polish phase builds the print layouts. */
export default function PrintPlaceholder({ kind }: { kind: string }) {
  const { sectionId = '' } = useParams()
  const navigate = useNavigate()

  return (
    <div className="min-h-screen bg-paper px-6 py-16">
      <div className="mx-auto max-w-xl">
        <p className="mb-4 text-center text-sm text-ink3">{school.name}</p>
        <EmptyState
          icon={Printer}
          title={`Printable ${kind} for ${sectionLabel(sectionId)}`}
          description="The print layout is built in the polish phase."
          action={{ label: 'Back', onClick: () => navigate(-1) }}
        />
      </div>
    </div>
  )
}
