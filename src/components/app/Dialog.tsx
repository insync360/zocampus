import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog as UIDialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

const SIZES = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl' }

interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** Step labels for short multi-step flows. */
  steps?: string[]
  /** 0-based index into steps. */
  currentStep?: number
  size?: keyof typeof SIZES
}

/** Centered modal for confirmations and short flows. Use SidePanel for forms. */
export function Dialog({ open, onOpenChange, title, description, children, footer, steps, currentStep = 0, size = 'md' }: DialogProps) {
  return (
    <UIDialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        {...(description ? {} : { 'aria-describedby': undefined })}
        className={cn('gap-0 rounded-panel p-0', SIZES[size])}
      >
        <div className="px-6 pt-6 pb-4">
          {steps && <StepIndicator steps={steps} current={currentStep} className="mb-5 pr-8" />}
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="text-lg font-bold text-ink">{title}</DialogTitle>
            {description && <DialogDescription className="text-ink3">{description}</DialogDescription>}
          </DialogHeader>
        </div>
        {children && <div className="max-h-[60vh] overflow-y-auto px-6 pb-5">{children}</div>}
        {footer && <DialogFooter className="border-t border-line px-6 py-4">{footer}</DialogFooter>}
      </DialogContent>
    </UIDialog>
  )
}

export function StepIndicator({ steps, current, className }: { steps: string[]; current: number; className?: string }) {
  return (
    <ol className={cn('flex items-center gap-2', className)} aria-label={`Step ${current + 1} of ${steps.length}`}>
      {steps.map((label, i) => {
        const done = i < current
        const active = i === current
        return (
          <li key={label} className="flex min-w-0 flex-1 items-center gap-2" aria-current={active ? 'step' : undefined}>
            <span
              className={cn(
                'flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                done && 'bg-role text-white',
                active && 'text-role ring-2 ring-role ring-inset',
                !done && !active && 'bg-paper2 text-ink3',
              )}
            >
              {done ? <Check className="size-3.5" aria-hidden /> : i + 1}
            </span>
            <span className={cn('truncate text-xs font-semibold', active ? 'text-ink' : 'text-ink3')}>{label}</span>
            {i < steps.length - 1 && <span className={cn('h-px min-w-3 flex-1', done ? 'bg-role' : 'bg-line')} aria-hidden />}
          </li>
        )
      })}
    </ol>
  )
}

interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  /** Names the action, e.g. "Delete homework". */
  confirmLabel: string
  cancelLabel?: string
  tone?: 'default' | 'destructive'
  onConfirm: () => void
}

export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, cancelLabel = 'Cancel', tone = 'default', onConfirm }: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'destructive' ? 'destructive' : 'default'}
            onClick={() => {
              onConfirm()
              onOpenChange(false)
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    />
  )
}
