import { useRef, type ReactNode } from 'react'
import { FileText, Paperclip, X } from 'lucide-react'
import { ticketAttachmentProblem, TICKET_ATTACHMENT_MAX_BYTES, type TicketStatus } from '@shared/support'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatTime } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { ticketFileType, TicketUploadError } from '@/lib/ticketsApi'
import type { Lang, TFunction } from '@/i18n'
import { Button } from '@/components/ui/button'

// Pieces shared by the Help page's list, thread and raise-ticket form (Prompt 33, BILL-6).

/** Pill colour per status; the pill always carries the status in words. */
export const TICKET_STATUS_VARIANT: Record<TicketStatus, StatusKey> = {
  open: 'warn',
  in_progress: 'warn',
  waiting_school: 'bad',
  resolved: 'good',
  closed: 'neutral',
}

/** "Fri, 2 Oct, 10:00 AM" in the reader's language (the browser's time zone). */
export function whenText(iso: string, lang: Lang): string {
  const d = new Date(iso)
  return `${formatDate(d, { lang })}, ${formatTime(d)}`
}

/** What went wrong, in the reader's language (the server's own message when it has one for people). */
export function helpErrorText(t: TFunction<'help'>, error: unknown): string {
  if (error instanceof TicketUploadError) return t('error.upload')
  if (error instanceof ApiError) {
    if (error.code === 'rate_limited') return t('error.rateLimited')
    if (error.code === 'school_suspended') return t('error.suspended')
    if (t.lang === 'en' && error.status >= 400 && error.status < 500 && error.message) return error.message
  }
  return t('error.generic')
}

/** 'type' | 'size' | null for a picked file. */
export function fileProblem(file: File): 'type' | 'size' | null {
  const contentType = ticketFileType(file)
  if (!contentType) return 'type'
  if (file.size > TICKET_ATTACHMENT_MAX_BYTES) return 'size'
  return ticketAttachmentProblem({ contentType, sizeBytes: file.size }) ? 'size' : null
}

/** An optional file: a button to pick one, or the picked file with a remove button. */
export function AttachmentPicker({
  t,
  file,
  error,
  disabled,
  onPick,
}: {
  t: TFunction<'help'>
  file: File | null
  error?: string
  disabled?: boolean
  onPick: (file: File | null, problem: 'type' | 'size' | null) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-col gap-1.5">
      {file ? (
        <div className="flex max-w-sm items-center gap-3 rounded-card border border-line bg-paper2/60 p-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-paper text-ink2 ring-1 ring-line ring-inset">
            <FileText className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink" title={file.name}>
            {file.name}
          </span>
          <Button type="button" variant="ghost" size="icon-sm" disabled={disabled} aria-label={t('attach.remove', { file: file.name })} onClick={() => onPick(null, null)}>
            <X />
          </Button>
        </div>
      ) : (
        <>
          <input
            ref={picker}
            type="file"
            accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              const chosen = e.target.files?.[0]
              e.target.value = ''
              if (!chosen) return
              const problem = fileProblem(chosen)
              onPick(problem ? null : chosen, problem)
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => picker.current?.click()}>
              <Paperclip />
              {t('attach.add')}
            </Button>
            <span className="text-xs text-ink3">{t('attach.hint')}</span>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-xs font-medium text-bad">
          {error}
        </p>
      )}
    </div>
  )
}

/** A labelled form field with its error underneath. */
export function Field({ label, htmlFor, error, children }: { label: ReactNode; htmlFor: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-medium text-ink">
        {label}
      </label>
      {children}
      {error && (
        <p role="alert" className="text-xs font-medium text-bad">
          {error}
        </p>
      )}
    </div>
  )
}
