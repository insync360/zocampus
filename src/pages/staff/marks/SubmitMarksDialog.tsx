import type { ReactNode } from 'react'
import { useT } from '@/i18n'
import { Dialog, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { gradeOfPct, gradeVariant, namesText, round1, type MarksStats } from './grading'

interface SubmitMarksDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  max: number
  stats: MarksStats
  onConfirm: () => void
  /** The submit is on its way (an API session): the confirm button waits. */
  busy?: boolean
}

/** Confirmation with the class average and the highest and lowest marks. */
export function SubmitMarksDialog({ open, onOpenChange, title, max, stats, onConfirm, busy = false }: SubmitMarksDialogProps) {
  const t = useT('marks')
  const c = useT('common')
  const avgPct = stats.average == null ? null : (stats.average / max) * 100
  const highestNames = stats.highest && namesText(stats.highest.names)
  const lowestNames = stats.lowest && namesText(stats.lowest.names)
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={t('submit.desc')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {c('back')}
          </Button>
          <Button onClick={onConfirm} disabled={busy}>
            {t('submit.confirm')}
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-3 gap-3">
        <Figure
          label={t('summary.average')}
          value={stats.average == null ? '—' : `${round1(stats.average)}/${max}`}
          sub={
            avgPct != null && (
              <span className="flex items-center gap-1.5">
                {round1(avgPct)}%
                <StatusPill size="sm" variant={gradeVariant(gradeOfPct(avgPct))}>
                  {gradeOfPct(avgPct)}
                </StatusPill>
              </span>
            )
          }
        />
        <Figure label={t('submit.highest')} value={stats.highest ? `${stats.highest.value}/${max}` : '—'} sub={highestNames} subTitle={highestNames} />
        <Figure label={t('submit.lowest')} value={stats.lowest ? `${stats.lowest.value}/${max}` : '—'} sub={lowestNames} subTitle={lowestNames} />
      </dl>
      <p className="mt-4 text-sm text-ink2">{t('submit.counts', { present: stats.present, absent: stats.absent, total: stats.total })}</p>
    </Dialog>
  )
}

function Figure({ label, value, sub, subTitle }: { label: string; value: string; sub?: ReactNode; subTitle?: string }) {
  return (
    <div className="min-w-0 rounded-card bg-paper2 p-3">
      <dt className="text-xs font-semibold text-ink3">{label}</dt>
      <dd className="mt-1 text-xl font-extrabold text-ink tabular-nums">{value}</dd>
      {sub && (
        <dd className="mt-1 truncate text-xs text-ink2" title={subTitle}>
          {sub}
        </dd>
      )}
    </div>
  )
}
