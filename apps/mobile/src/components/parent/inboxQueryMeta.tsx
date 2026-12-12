// What a query's category and status read as, for the parent's query list, thread and "Raise a query" sheet.
import type { QueryCategory, QueryStatus } from '@shared/threads'
import { useT } from '../../i18n'
import type { PTone } from '../../parentTheme'
import { StatusPill } from '../../ui/parent'

/** Categories are stored in English; parents see them in their language. */
export const CATEGORY_KEY: Record<QueryCategory, string> = {
  Fees: 'queries.category.fees',
  Transport: 'queries.category.transport',
  Academics: 'queries.category.academics',
  Other: 'queries.category.other',
}

/** Open = clay (waiting on the school), in progress = primary dot, resolved = green. The word carries the meaning. */
const STATUS: Record<QueryStatus, { tone: PTone; labelKey: string }> = {
  open: { tone: 'warn', labelKey: 'status.open' },
  in_progress: { tone: 'info', labelKey: 'status.inProgress' },
  resolved: { tone: 'good', labelKey: 'status.resolved' },
}

export function QueryStatusPill({ status }: { status: QueryStatus }) {
  const c = useT('common')
  return <StatusPill tone={STATUS[status].tone} label={c(STATUS[status].labelKey)} dot />
}
