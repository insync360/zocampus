import { Download } from 'lucide-react'
import { school } from '@/mock'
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
}

/** Mock preview of an attached document (no real files in this UI-only build). */
export function AttachmentPreview({ open, onOpenChange, fileName, title, subtitle }: AttachmentPreviewProps) {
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
            Close
          </Button>
          <Button onClick={() => toast.success('Attachment downloaded', { description: fileName })}>
            <Download />
            Download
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
          <p className="mt-6 text-xs text-ink3">Preview of a demo document</p>
        </div>
      </div>
    </Dialog>
  )
}
