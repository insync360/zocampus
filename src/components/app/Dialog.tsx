import type { ReactNode } from 'react'
import { Check, XIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'
import { Button } from '@/components/ui/button'
import {
  Dialog as UIDialog,
  DialogClose,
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
  const c = useT('common')
  return (
    <UIDialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        {...(description ? {} : { 'aria-describedby': undefined })}
        showCloseButton={false}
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
        {/* The primitive's own close button, with a translated label. */}
        <DialogClose className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4">
          <XIcon />
          <span className="sr-only">{c('close')}</span>
        </DialogClose>
      </DialogContent>
    </UIDialog>
  )
}

export function StepIndicator({ steps, current, className }: { steps: string[]; current: number; className?: string }) {
  const t = useT('ui')
  return (
    <ol className={cn('flex items-center gap-2', className)} aria-label={t('dialog.stepOf', { current: current + 1, total: steps.length })}>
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
  /** Defaults to "Cancel" in the active language. */
  cancelLabel?: string
  tone?: 'default' | 'destructive'
  onConfirm: () => void
}

export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, cancelLabel, tone = 'default', onConfirm }: ConfirmDialogProps) {
  const c = useT('common')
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
            {cancelLabel ?? c('cancel')}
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
