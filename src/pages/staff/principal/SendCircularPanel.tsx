import { useState, type ReactNode } from 'react'
import { formatNumber } from '@/lib/format'
import { getAudienceReach, sectionLabel, sections } from '@/mock'
import { useDataStore } from '@/store'
import { SidePanel, toast } from '@/components/app'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'

const AUDIENCES = ['All parents', 'All staff', ...sections.map((s) => `Class ${sectionLabel(s.id)} parents`)]

/** Quick actions → Send circular. It goes out in the app and on WhatsApp and appears in the parents' (or staff) inbox. */
export function SendCircularPanel({ open, onOpenChange, sentBy }: { open: boolean; onOpenChange: (open: boolean) => void; sentBy: string }) {
  const sendCircular = useDataStore((s) => s.sendCircular)
  const [audience, setAudience] = useState(AUDIENCES[0])
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [tried, setTried] = useState(false)
  const titleError = tried && !title.trim() ? 'Add a title.' : undefined
  const bodyError = tried && !body.trim() ? 'Write the message.' : undefined

  function send() {
    setTried(true)
    if (!title.trim() || !body.trim()) return
    // Same action as Communication → Compose: the circular arrives unread, with delivery figures and an audit entry.
    const reach = getAudienceReach(audience)
    sendCircular({ title: title.trim(), body: body.trim(), audience, channels: ['push', 'whatsapp'], sentBy, reach: { recipients: reach.recipients, whatsapp: reach.whatsapp, sms: reach.sms } })
    onOpenChange(false)
    toast.success('Circular sent', { description: `${audience} · ${formatNumber(reach.recipients)} ${reach.unit} · in the app and on WhatsApp` })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Send circular"
      description="Goes out in the app and on WhatsApp straight away."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={send}>Send circular</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="To" htmlFor="circular-audience">
          <Select value={audience} onValueChange={setAudience}>
            <SelectTrigger id="circular-audience" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AUDIENCES.map((a) => (
                <SelectItem key={a} value={a}>
                  {a}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Title" htmlFor="circular-title" error={titleError}>
          <Input id="circular-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. School closed on Monday for Ganesh Chaturthi" aria-invalid={Boolean(titleError)} />
        </Field>
        <Field label="Message" htmlFor="circular-body" error={bodyError}>
          <Textarea id="circular-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write the circular…" aria-invalid={Boolean(bodyError)} />
        </Field>
      </div>
    </SidePanel>
  )
}

function Field({ label, htmlFor, error, children }: { label: string; htmlFor: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={htmlFor} className="text-ink">
        {label}
      </Label>
      {children}
      {error && <p className="text-xs font-medium text-bad">{error}</p>}
    </div>
  )
}
