import { useState } from 'react'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatTime, parseISODate } from '@/lib/format'
import { fullName, getAllAttendanceCorrections, getStudent, HISTORY_DAYS, sectionLabel, TODAY_ISO, type AttendanceStatus, type CorrectionRow } from '@/mock'
import { useLiveData } from '@/store'
import { DataTable, EmptyState, FilterBar, StatusPill, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** The student's name: the people cache's, else as the API recorded it with the correction. */
const studentName = (r: CorrectionRow) => {
  const s = r.studentId ? getStudent(r.studentId) : undefined
  return s ? fullName(s) : (r.studentName ?? '')
}

const STATUS: Record<AttendanceStatus, { label: string; variant: StatusKey }> = {
  present: { label: 'Present', variant: 'good' },
  absent: { label: 'Absent', variant: 'bad' },
  late: { label: 'Late', variant: 'warn' },
  halfday: { label: 'Half day', variant: 'warn' },
  leave: { label: 'Leave', variant: 'neutral' },
  holiday: { label: 'Holiday', variant: 'neutral' },
}

/** Every attendance correction, newest first, filterable by section, student and date range. */
export function CorrectionsTab() {
  useLiveData()
  const rows = getAllAttendanceCorrections()
  const [filters, setFilters] = useState<FilterValues>({})
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const sectionIds = [...new Set(rows.map((r) => r.sectionId))].sort()
  const defs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Student', placeholder: 'Student name' },
    { type: 'select', id: 'section', label: 'Section', options: sectionIds.map((id) => ({ value: id, label: sectionLabel(id) })) },
  ]
  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const filtered = rows.filter((r) => {
    const name = studentName(r)
    return (
      (!filters.section || r.sectionId === filters.section) &&
      (!q || (name && name.toLowerCase().includes(q))) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to)
    )
  })

  const columns: Column<CorrectionRow>[] = [
    { id: 'date', header: 'Date', accessor: (r) => r.date, sortable: true, width: '120px', cell: (r) => <span className="whitespace-nowrap">{formatDate(parseISODate(r.date))}</span> },
    {
      id: 'student',
      header: 'Student',
      accessor: (r) => studentName(r),
      sortable: true,
      cell: (r) => {
        const name = studentName(r)
        return (
          <span className="block leading-tight">
            <span className="block font-semibold text-ink">{name ? name : `Register · ${r.changes} ${r.changes === 1 ? 'change' : 'changes'}`}</span>
            <span className="block text-xs text-ink3">
              {sectionLabel(r.sectionId)} · {r.period ? `Period ${r.period}` : 'Morning register'}
            </span>
          </span>
        )
      },
    },
    {
      id: 'change',
      header: 'From → to',
      cell: (r) =>
        r.from && r.to ? (
          <span className="inline-flex items-center gap-1.5">
            <StatusPill variant={STATUS[r.from].variant} size="sm">
              {STATUS[r.from].label}
            </StatusPill>
            <span aria-hidden className="text-ink3">
              →
            </span>
            <span className="sr-only">to</span>
            <StatusPill variant={STATUS[r.to].variant} size="sm">
              {STATUS[r.to].label}
            </StatusPill>
          </span>
        ) : (
          <span className="text-xs text-ink3">Per student not recorded</span>
        ),
    },
    { id: 'reason', header: 'Reason', accessor: (r) => r.reason, cell: (r) => <span className="text-ink2">{r.reason}</span> },
    { id: 'by', header: 'Corrected by', accessor: (r) => r.by, sortable: true },
    { id: 'at', header: 'At', accessor: (r) => r.at, width: '90px', cell: (r) => <span className="whitespace-nowrap text-ink2 tabular-nums">{formatTime(r.at)}</span> },
  ]

  return (
    <DataTable
      label="Attendance corrections"
      data={filtered}
      columns={columns}
      getRowId={(r) => r.id}
      pageSize={25}
      initialSort={{ id: 'date', dir: 'desc' }}
      toolbar={
        <FilterBar
          filters={defs}
          values={filters}
          onChange={setFilters}
          actions={
            <span className="flex items-center gap-2">
              <Label htmlFor="corr-from" className="text-ink3">
                From
              </Label>
              <Input id="corr-from" type="date" min={HISTORY_DAYS[0]} max={TODAY_ISO} value={from} onChange={(e) => setFrom(e.target.value)} className="w-40 bg-paper" />
              <Label htmlFor="corr-to" className="text-ink3">
                To
              </Label>
              <Input id="corr-to" type="date" min={HISTORY_DAYS[0]} max={TODAY_ISO} value={to} onChange={(e) => setTo(e.target.value)} className="w-40 bg-paper" />
            </span>
          }
        />
      }
      emptyState={
        <EmptyState
          compact
          module="att"
          title={q ? `No corrections match "${(filters.q as string).trim()}"` : 'No corrections match'}
          description="Corrections made from registers or student profiles appear here with who made them and why."
          action={{
            label: 'Clear filters',
            onClick: () => {
              setFilters({})
              setFrom('')
              setTo('')
            },
          }}
        />
      }
    />
  )
}
