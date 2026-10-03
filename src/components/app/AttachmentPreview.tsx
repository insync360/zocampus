import { Download } from 'lucide-react'
import { school } from '@/mock'
import { useT } from '@/i18n'
import { Button } from '@/components/ui/button'
import { Dialog } from './Dialog'
import { toast } from './Toast'

interface AttachmentPreviewProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  fileName: string
  /** Document heading shown on the mock page. */
  title: string
  subtitle?: string
  /** Downloads the real file (an API session's signed link). Without it, Download is the demo's toast. */
  onDownload?: () => void
}

/** Mock preview of an attached document (no real files in this UI-only build). */
export function AttachmentPreview({ open, onOpenChange, fileName, title, subtitle, onDownload }: AttachmentPreviewProps) {
  const t = useT('ui')
  const c = useT('common')
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={fileName}
      description={subtitle}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {c('close')}
          </Button>
          <Button onClick={() => (onDownload ? onDownload() : toast.success(t('attachment.downloaded'), { description: fileName }))}>
            <Download />
            {c('download')}
          </Button>
        </>
      }
    >
      <div className="rounded-card bg-paper2 p-6">
        <div className="mx-auto aspect-[1/1.3] w-full max-w-sm rounded-md bg-paper p-6 shadow-sm ring-1 ring-line">
          <p className="text-[11px] font-bold tracking-wide text-ink3 uppercase">{school.name}</p>
          <p className="mt-2 font-bold text-ink">{title}</p>
          {subtitle && <p className="text-xs text-ink3">{subtitle}</p>}
          <div className="mt-5 space-y-2.5" aria-hidden>
            {[92, 78, 85, 60, 88, 72, 54, 80].map((w, i) => (
              <div key={i} className="h-2 rounded-full bg-line" style={{ width: `${w}%` }} />
            ))}
          </div>
          <p className="mt-6 text-xs text-ink3">{t('attachment.demo')}</p>
        </div>
      </div>
    </Dialog>
  )
}
