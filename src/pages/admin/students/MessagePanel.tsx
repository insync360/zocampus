import { useEffect, useState } from 'react'
import { fullName, getGuardiansOf, type Channel, type Student } from '@/mock'
import { SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Field } from './studentsUi'

const CHANNELS: { value: Channel; label: string }[] = [
  { value: 'push', label: 'App' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'sms', label: 'SMS' },
]

/** Message the parents of one student (choose guardians) or of many (bulk). */
export function MessagePanel({ open, onOpenChange, students }: { open: boolean; onOpenChange: (open: boolean) => void; students: Student[] }) {
  const single = students.length === 1 ? students[0] : undefined
  const guardians = single ? getGuardiansOf(single.id) : []
  const guardianCount = single ? guardians.length : new Set(students.flatMap((s) => s.guardianIds)).size
  const [to, setTo] = useState<string[]>([])
  const [channels, setChannels] = useState<Channel[]>(['push', 'whatsapp'])
  const [text, setText] = useState('')
  const [submitted, setSubmitted] = useState(false)

  useEffect(() => {
    if (!open) return
    setTo(single ? guardians.slice(0, 1).map((g) => g.id) : [])
    setChannels(['push', 'whatsapp'])
    setText('')
    setSubmitted(false)
    // Reset only when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const errors = {
    to: single && to.length === 0 ? 'Choose at least one guardian.' : '',
    channels: channels.length ? '' : 'Choose at least one channel.',
    text: text.trim() ? '' : 'Write the message.',
  }

  function send() {
    setSubmitted(true)
    if (errors.to || errors.channels || errors.text) return
    const names = guardians.filter((g) => to.includes(g.name) || to.includes(g.id)).map((g) => g.name)
    onOpenChange(false)
    toast.success('Message sent', { description: single ? `To ${names.join(' and ')}` : `To the parents of ${students.length} students (${guardianCount} guardians)` })
  }

  const toggle = <T,>(list: T[], value: T, on: boolean) => (on ? [...list, value] : list.filter((v) => v !== value))

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Message parents"
      description={single ? `About ${fullName(single)}` : `Parents of ${students.length} selected students`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={send}>Send message</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {single ? (
          <Field label="To" error={submitted ? errors.to : ''}>
            <div className="flex flex-col gap-2">
              {guardians.map((g) => (
                <Label key={g.id} className="flex cursor-pointer items-center gap-3 rounded-control border border-line px-3 py-2.5 font-normal">
                  <Checkbox checked={to.includes(g.id)} onCheckedChange={(c) => setTo((t) => toggle(t, g.id, c === true))} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-ink capitalize">
                      {g.name} · {g.relation}
                    </span>
                    <span className="block text-xs text-ink3">{g.phone}</span>
                  </span>
                  {!g.hasWhatsApp && <StatusPill size="sm">No WhatsApp</StatusPill>}
                </Label>
              ))}
            </div>
          </Field>
        ) : (
          <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
            Goes to {guardianCount} guardians of {students.length} students.
          </p>
        )}

        <Field label="Send by" error={submitted ? errors.channels : ''}>
          <div className="flex flex-wrap gap-4">
            {CHANNELS.map((c) => (
              <Label key={c.value} className="flex cursor-pointer items-center gap-2 font-normal text-ink">
                <Checkbox checked={channels.includes(c.value)} onCheckedChange={(v) => setChannels((list) => toggle(list, c.value, v === true))} />
                {c.label}
              </Label>
            ))}
          </div>
        </Field>

        <Field label="Message" htmlFor="parent-message" error={submitted ? errors.text : ''}>
          <Textarea id="parent-message" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write to the parents" aria-invalid={Boolean(submitted && errors.text)} />
        </Field>
      </div>
    </SidePanel>
  )
}
