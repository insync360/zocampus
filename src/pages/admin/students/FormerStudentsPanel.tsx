import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { useFormerStudents } from '@/data/people/loaders'
import { STATUS_LABEL, STATUS_VARIANT } from '@/data/lifecycle/read'
import { EmptyState, SidePanel, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { profileUrl } from './studentsUi'

/**
 * Prompt 34 (API sessions): the students who have left, withdrawn or graduated at a year rollover. They aren't in the
 * students list; this is the way to their profile (their history, the transfer certificate, a reinstatement).
 */
export function FormerStudentsPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const former = useFormerStudents(open)
  const [query, setQuery] = useState('')
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = former.data ?? []
    return q ? list.filter((s) => s.name.toLowerCase().includes(q) || s.admissionNo.toLowerCase().includes(q)) : list
  }, [former.data, query])

  return (
    <SidePanel open={open} onOpenChange={onOpenChange} title="Former students" description="Students who were withdrawn or who graduated. Open one to see their history, print the transfer certificate or reinstate them.">
      {former.loading ? (
        <p className="text-sm text-ink3">Loading former students…</p>
      ) : former.failed ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-ink2">The list could not be loaded.</p>
          <Button variant="outline" onClick={former.retry}>
            Try again
          </Button>
        </div>
      ) : !former.data?.length ? (
        <EmptyState compact module="stu" title="No former students" description="A student you withdraw, or one who graduates at the year rollover, is listed here." />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
            <Input aria-label="Search former students" placeholder="Search by name or admission number" className="pl-9" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {rows.length ? (
            <ul className="divide-y divide-line rounded-card border border-line">
              {rows.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-paper2"
                    onClick={() => {
                      onOpenChange(false)
                      navigate(profileUrl(s.id))
                    }}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">{s.name}</span>
                      <span className="block text-xs text-ink3 tabular-nums">{s.admissionNo}</span>
                    </span>
                    <StatusPill variant={STATUS_VARIANT[s.status]} size="sm">
                      {STATUS_LABEL[s.status]}
                    </StatusPill>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink3">No former student matches “{query.trim()}”.</p>
          )}
        </div>
      )}
    </SidePanel>
  )
}
