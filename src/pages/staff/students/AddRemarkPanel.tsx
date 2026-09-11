import { useState } from 'react'
import { cn } from '@/lib/utils'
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
  const [category, setCategory] = useState<RemarkCategory | null>(null)
  const [text, setText] = useState('')
  const [share, setShare] = useState(false)
  const [tried, setTried] = useState(false)

  const categoryError = tried && !category ? 'Pick a category.' : undefined
  const textError = tried && !text.trim() ? 'Write the remark.' : undefined

  function save() {
    setTried(true)
    if (!category || !text.trim()) return
    onSave({ category, text: text.trim(), sharedWithParent: share })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Add remark"
      description={`About ${studentName} · dated today`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save}>Add remark</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <p id="remark-category-label" className="text-sm font-medium text-ink">
            Category
          </p>
          <div role="radiogroup" aria-labelledby="remark-category-label" className="grid grid-cols-2 gap-2">
            {REMARK_ORDER.map((c) => {
              const on = category === c
              return (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setCategory(c)}
                  className={cn(
                    'flex h-control cursor-pointer items-center gap-3 rounded-control border px-3 text-left text-sm font-semibold',
                    on ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
                  )}
                >
                  <span aria-hidden className={cn('flex size-4 items-center justify-center rounded-full border-2', on ? 'border-role' : 'border-ink3/40')}>
                    {on && <span className="size-2 rounded-full bg-role" />}
                  </span>
                  {REMARK_CATEGORY[c].label}
                </button>
              )
            })}
          </div>
          {categoryError && <p className="text-xs font-medium text-bad">{categoryError}</p>}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="remark-text" className="text-ink">
            Remark
          </Label>
          <Textarea
            id="remark-text"
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`e.g. ${studentName} explained the solution to the class with confidence.`}
            aria-invalid={Boolean(textError)}
          />
          {textError && <p className="text-xs font-medium text-bad">{textError}</p>}
        </div>

        <div className="flex items-start justify-between gap-4 rounded-card border border-line p-4">
          <div>
            <Label htmlFor="remark-share" className="text-ink">
              Share with parent
            </Label>
            <p className="mt-1 text-xs text-ink3">{share ? `${studentName}'s parents see this in their app.` : 'Only staff see this remark.'}</p>
          </div>
          <Switch id="remark-share" checked={share} onCheckedChange={setShare} />
        </div>
      </div>
    </SidePanel>
  )
}
