import type { ReactNode } from 'react'
import { XIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/lib/responsive'
import { useT } from '@/i18n'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'

interface SidePanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  /** default 480px, wide 640px */
  size?: 'default' | 'wide'
  /** Sticky footer actions. Put the primary action last. */
  footer?: ReactNode
  children: ReactNode
}

/** Right-side drawer, and the default container for forms. On phones it becomes a full-height bottom sheet (Prompt 34). */
export function SidePanel({ open, onOpenChange, title, description, size = 'default', footer, children }: SidePanelProps) {
  const c = useT('common')
  const phone = useIsPhone()
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={phone ? 'bottom' : 'right'}
        {...(description ? {} : { 'aria-describedby': undefined })}
        showCloseButton={false}
        className={cn(
          'w-full gap-0 p-0',
          phone
            ? 'h-[92dvh] max-h-[92dvh] max-w-none rounded-t-panel sm:max-w-none'
            : cn('rounded-l-panel', size === 'wide' ? 'max-w-[640px] sm:max-w-[640px]' : 'max-w-[480px] sm:max-w-[480px]'),
        )}
      >
        <SheetHeader className={cn('gap-1 border-b border-line py-5 pr-14', phone ? 'px-4' : 'px-6')}>
          <SheetTitle className="text-lg font-bold text-ink">{title}</SheetTitle>
          {description && <SheetDescription className="text-ink3">{description}</SheetDescription>}
        </SheetHeader>
        <div className={cn('min-h-0 flex-1 overflow-y-auto py-5', phone ? 'px-4' : 'px-6')}>{children}</div>
        {footer && (
          <SheetFooter
            className={cn(
              'mt-0 flex-row justify-end gap-2 border-t border-line bg-paper py-4',
              phone ? 'px-4 pb-[max(1rem,env(safe-area-inset-bottom))]' : 'px-6',
            )}
          >
            {footer}
          </SheetFooter>
        )}
        {/* The primitive's own close button, with a translated label. */}
        <SheetClose className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-secondary">
          <XIcon className="size-4" />
          <span className="sr-only">{c('close')}</span>
        </SheetClose>
      </SheetContent>
    </Sheet>
  )
}
