import { useState } from 'react'
import type { ScoreRow } from '@shared/admissions-field'
import { formatNumber } from '@/lib/format'
import { useScoreboardQuery } from '@/data/admissions/hooks'
import { monthToDate, scoreTotals, type ScoreTotals } from '@/data/admissions/view'
import { DataTable, EmptyState, Skeleton, type Column } from '@/components/app'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAdmissions } from './source'

const NUMBERS: [keyof ScoreTotals, string][] = [
  ['visits', 'Visits'],
  ['leadsCreated', 'Leads created'],
  ['leadsAssigned', 'Leads assigned'],
  ['followUpsOverdue', 'Follow-ups overdue'],
  ['admitted', 'Admitted'],
  ['flaggedVisits', 'Flagged visits'],
]

/** Scoreboard (Phase 4, real schools, admissions.scoreboard.view): per person, for a date range, with a totals row. */
export function ScoreboardTab() {
  const { today } = useAdmissions()
  const [range, setRange] = useState(() => monthToDate(today))
  const valid = Boolean(range.from && range.to && range.from <= range.to)
  const query = useScoreboardQuery(range, valid)
  const rows = query.data ?? []
  const totals = scoreTotals(rows)

  const columns: Column<ScoreRow>[] = [
    { id: 'name', header: 'Person', accessor: (r) => r.name, sortable: true, hideable: false, cell: (r) => <span className="font-semibold text-ink">{r.name}</span> },
    ...NUMBERS.map(
      ([key, header]): Column<ScoreRow> => ({
        id: key,
        header,
        align: 'right',
        sortable: true,
        accessor: (r) => r[key],
        cell: (r) => <span className={key === 'flaggedVisits' && r[key] > 0 ? 'font-semibold text-warn tabular-nums' : 'tabular-nums'}>{formatNumber(r[key])}</span>,
      }),
    ),
  ]
  const footerRow = Object.fromEntries([['name', 'Total'], ...NUMBERS.map(([key]) => [key, <span key={key} className="tabular-nums">{formatNumber(totals[key])}</span>])])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="score-from" className="text-xs text-ink3">
            From
          </Label>
          <Input id="score-from" type="date" max={range.to || today} value={range.from} onChange={(ev) => setRange((r) => ({ ...r, from: ev.target.value }))} className="w-44 bg-paper" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="score-to" className="text-xs text-ink3">
            To
          </Label>
          <Input id="score-to" type="date" min={range.from} max={today} value={range.to} onChange={(ev) => setRange((r) => ({ ...r, to: ev.target.value }))} className="w-44 bg-paper" />
        </div>
        {!valid && <p className="pb-2 text-xs font-medium text-bad">Pick a start date on or before the end date.</p>}
      </div>
      {!valid ? null : query.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : query.isError ? (
        <EmptyState compact module="adm" title="The scoreboard didn't load" description="Check the connection and try again." action={{ label: 'Try again', onClick: () => void query.refetch() }} />
      ) : (
        <DataTable
          label="Scoreboard"
          data={rows}
          columns={columns}
          getRowId={(r) => r.personId}
          initialSort={{ id: 'visits', dir: 'desc' }}
          pagination={false}
          controls={false}
          footerRow={rows.length ? footerRow : undefined}
          emptyState={
            <EmptyState compact module="adm" title="Nothing in these dates" description="No visits or leads by anyone in this range. Try a wider range." action={{ label: 'This month', onClick: () => setRange(monthToDate(today)) }} />
          }
        />
      )}
    </div>
  )
}
