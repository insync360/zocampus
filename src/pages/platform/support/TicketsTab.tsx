import { LifeBuoy } from 'lucide-react'
import { EmptyState } from '@/components/app'

/** The ticket queue (Prompt 33, BILL-6). Placeholder: replaced when the tickets screens land. */
export function TicketsTab() {
  return (
    <EmptyState
      icon={LifeBuoy}
      title="The ticket queue is being built"
      description="Tickets schools raise from Help will be listed here, with their status, assignee and replies. Use the Access tab meanwhile."
    />
  )
}
