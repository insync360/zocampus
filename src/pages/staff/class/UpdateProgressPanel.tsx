import { useState } from 'react'
import { Slider } from 'radix-ui'
import { formatDate, parseISODate } from '@/lib/format'
import { useT } from '@/i18n'
import { learningToday, type Chapter } from '@/mock'
import { SidePanel, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { CHAPTER_STATUS, isOverdue, statusFor, targetRange } from './syllabus'
import { useYearWriteBlock } from '@/data/years/mode'
import { YearLockHint } from '@/components/app'

interface UpdateProgressPanelProps {
  chapter?: Chapter
  /** Chapter number in the plan. */
  number?: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (chapter: Chapter, progressPct: number, note: string) => void
  /** A save is on its way (the button waits). */
  saving?: boolean
}

/** Slider 0–100 in steps of 5; the status follows the value. */
export function UpdateProgressPanel({ chapter, number, open, onOpenChange, onSave, saving = false }: UpdateProgressPanelProps) {
  const yearLock = useYearWriteBlock()
  const t = useT('teacher')
  const c = useT('common')
  const [value, setValue] = useState(chapter?.progressPct ?? 0)
  const [note, setNote] = useState(chapter?.note ?? '')
  if (!chapter) return null

  const statusNow = statusFor(value)
  const completedOn = value >= 100 ? (chapter.actualEnd ?? learningToday()) : undefined

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('upd.title')}
      description={t('upd.chapter', { n: number ?? '', title: chapter.title })}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {c('cancel')}
          </Button>
          <YearLockHint lock={yearLock} />
          <Button onClick={() => onSave(chapter, value, note)} disabled={saving || yearLock.blocked}>
            {c('save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <dl className="grid grid-cols-2 gap-3 rounded-card bg-paper2 p-4 text-sm">
          <div>
            <dt className="text-xs text-ink3">{t('upd.targetDates')}</dt>
            <dd className="mt-0.5 font-semibold text-ink">{targetRange(chapter)}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink3">{t('upd.savedProgress')}</dt>
            <dd className="mt-0.5 font-semibold text-ink">
              {chapter.progressPct}% · {t(`chapter.${chapter.status}`)}
            </dd>
          </div>
        </dl>

        {isOverdue(chapter) && value < 100 && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink2">
            <StatusPill variant="bad" size="sm">
              {t('overdue')}
            </StatusPill>
            {t('upd.overdueHint')}
          </p>
        )}

        <div>
          <div className="flex items-center justify-between gap-3">
            <Label id="chapter-progress-label" className="text-ink">
              {t('progress')}
            </Label>
            <StatusPill variant={CHAPTER_STATUS[statusNow].variant}>{t(`chapter.${statusNow}`)}</StatusPill>
          </div>
          <p className="mt-2 text-4xl font-extrabold text-ink tabular-nums" aria-live="polite">
            {value}%
          </p>
          <Slider.Root
            value={[value]}
            onValueChange={(v) => setValue(v[0] ?? 0)}
            min={0}
            max={100}
            step={5}
            aria-labelledby="chapter-progress-label"
            className="relative mt-4 flex h-6 w-full cursor-pointer touch-none items-center select-none"
          >
            <Slider.Track className="relative h-2 grow overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset">
              <Slider.Range className="absolute h-full rounded-full bg-aca" />
            </Slider.Track>
            <Slider.Thumb
              aria-label={t('upd.sliderAria')}
              className="block size-5 cursor-grab rounded-full border-2 border-aca bg-paper shadow-sm active:cursor-grabbing"
            />
          </Slider.Root>
          <div className="mt-1.5 flex justify-between text-xs text-ink3 tabular-nums" aria-hidden>
            {[0, 25, 50, 75, 100].map((n) => (
              <span key={n}>{n}%</span>
            ))}
          </div>
          <p className="mt-3 text-xs text-ink3">{t('upd.hint')}</p>
          {completedOn && (
            <p className="mt-2 text-sm text-ink2">
              {t.rich('upd.completedOn', { date: <span className="font-semibold text-ink">{formatDate(parseISODate(completedOn))}</span> })}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="chapter-note" className="text-ink">
            {c('note')} <span className="font-normal text-ink3">· {t('optional')}</span>
          </Label>
          <Textarea id="chapter-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('upd.notePlaceholder')} />
        </div>
      </div>
    </SidePanel>
  )
}
