import { Activity } from 'lucide-react'
import { EmptyState } from '@/components/app'

/** Incidents and planned maintenance (Prompt 33, BILL-6). Placeholder: replaced when the status screens land. */
export function StatusTab() {
  return (
    <EmptyState
      icon={Activity}
      title="Status and maintenance are being built"
      description="Incidents and planned maintenance for the public status page and the in-app banner will be entered here. Use the Access tab meanwhile."
    />
  )
}
