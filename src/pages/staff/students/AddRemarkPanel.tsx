import { useState } from 'react'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'
import type { RemarkCategory } from '@/mock'
import { SidePanel } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { REMARK_CATEGORY, REMARK_ORDER } from './helpers'

interface AddRemarkPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  studentName: string
  onSave: (remark: { category: RemarkCategory; text: string; sharedWithParent: boolean }) => void
}

/** Category, text and "Share with parent". The remark is dated today. */
export function AddRemarkPanel({ open, onOpenChange, studentName, onSave }: AddRemarkPanelProps) {
  const t = useT('students')
  const c = useT('common')
  const [category, setCategory] = useState<RemarkCategory | null>(null)
  const [text, setText] = useState('')
  const [share, setShare] = useState(false)
  const [tried, setTried] = useState(false)

  const categoryError = tried && !category ? t('panel.categoryError') : undefined
  const textError = tried && !text.trim() ? t('panel.textError') : undefined

  function save() {
    setTried(true)
    if (!category || !text.trim()) return
    onSave({ category, text: text.trim(), sharedWithParent: share })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('remarks.add')}
      description={t('panel.desc', { name: studentName })}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {c('cancel')}
          </Button>
          <Button onClick={save}>{t('remarks.add')}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <p id="remark-category-label" className="text-sm font-medium text-ink">
            {t('panel.category')}
          </p>
          <div role="radiogroup" aria-labelledby="remark-category-label" className="grid grid-cols-2 gap-2">
            {REMARK_ORDER.map((cat) => {
              const on = category === cat
              return (
                <button
                  key={cat}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setCategory(cat)}
                  className={cn(
                    'flex min-h-control cursor-pointer items-center gap-3 rounded-control border px-3 py-2 text-left text-sm font-semibold',
                    on ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
                  )}
                >
                  <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-role' : 'border-ink3/40')}>
                    {on && <span className="size-2 rounded-full bg-role" />}
                  </span>
                  {REMARK_CATEGORY[cat].label}
                </button>
              )
            })}
          </div>
          {categoryError && <p className="text-xs font-medium text-bad">{categoryError}</p>}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="remark-text" className="text-ink">
            {t('panel.remark')}
          </Label>
          <Textarea
            id="remark-text"
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('panel.placeholder', { name: studentName })}
            aria-invalid={Boolean(textError)}
          />
          {textError && <p className="text-xs font-medium text-bad">{textError}</p>}
        </div>

        <div className="flex items-start justify-between gap-4 rounded-card border border-line p-4">
          <div>
            <Label htmlFor="remark-share" className="text-ink">
              {t('panel.share')}
            </Label>
            <p className="mt-1 text-xs text-ink3">{share ? t('panel.shareOn', { name: studentName }) : t('panel.shareOff')}</p>
          </div>
          <Switch id="remark-share" checked={share} onCheckedChange={setShare} />
        </div>
      </div>
    </SidePanel>
  )
}
