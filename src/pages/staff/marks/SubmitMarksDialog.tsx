import type { ReactNode } from 'react'
import { cbseGrade } from '@/lib/grades'
import { Dialog, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { gradeVariant, namesText, round1, type MarksStats } from './grading'

interface SubmitMarksDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  max: number
  stats: MarksStats
  onConfirm: () => void
}

/** Confirmation with the class average and the highest and lowest marks. */
export function SubmitMarksDialog({ open, onOpenChange, title, max, stats, onConfirm }: SubmitMarksDialogProps) {
  const avgPct = stats.average == null ? null : (stats.average / max) * 100
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description="After you submit, the marks are locked and go to the HOD for moderation."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Back
          </Button>
          <Button onClick={onConfirm}>Submit marks</Button>
        </>
      }
    >
      <dl className="grid grid-cols-3 gap-3">
        <Figure
          label="Class average"
          value={stats.average == null ? '—' : `${round1(stats.average)}/${max}`}
          sub={
            avgPct != null && (
              <span className="flex items-center gap-1.5">
                {round1(avgPct)}%
                <StatusPill size="sm" variant={gradeVariant(cbseGrade(avgPct))}>
                  {cbseGrade(avgPct)}
                </StatusPill>
              </span>
            )
          }
        />
        <Figure label="Highest" value={stats.highest ? `${stats.highest.value}/${max}` : '—'} sub={stats.highest && namesText(stats.highest.names)} />
        <Figure label="Lowest" value={stats.lowest ? `${stats.lowest.value}/${max}` : '—'} sub={stats.lowest && namesText(stats.lowest.names)} />
      </dl>
      <p className="mt-4 text-sm text-ink2">
        {stats.present} with marks · {stats.absent} absent · {stats.total} students
      </p>
    </Dialog>
  )
}

function Figure({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-card bg-paper2 p-3">
      <dt className="text-xs font-semibold text-ink3">{label}</dt>
      <dd className="mt-1 text-xl font-extrabold text-ink tabular-nums">{value}</dd>
      {sub && <dd className="mt-1 truncate text-xs text-ink2">{sub}</dd>}
    </div>
  )
}
