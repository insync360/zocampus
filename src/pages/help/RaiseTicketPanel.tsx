import { useState } from 'react'
import { Info } from 'lucide-react'
import { TICKET_BODY_MAX, TICKET_CATEGORIES, TICKET_SUBJECT_MAX, type TicketCategory, type TicketDto } from '@shared/support'
import { useT } from '@/i18n'
import { newIdempotencyKey } from '@/lib/api'
import { raiseTicket } from '@/lib/ticketsApi'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { AttachmentPicker, Field, helpErrorText } from './helpUi'

/**
 * Help → Raise a ticket. `page` is where the person was before they opened Help: it goes with the ticket, with the
 * window's size and the language, so the School OS team can see what they saw (the server adds the browser).
 */
export function RaiseTicketPanel({
  open,
  onOpenChange,
  page,
  onRaised,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  page: string
  onRaised: (ticket: TicketDto) => void
}) {
  const t = useT('help')
  // One key per opening of the form: a retry after a dropped connection raises the ticket once.
  const [key] = useState(newIdempotencyKey)
  const [category, setCategory] = useState<TicketCategory>('other')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [urgent, setUrgent] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string>()
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)

  const subjectError = tried && subject.trim().length < 3 ? t('form.err.subject') : undefined
  const bodyError = tried && !body.trim() ? t('form.err.body') : undefined

  async function submit() {
    setTried(true)
    if (subject.trim().length < 3 || !body.trim() || saving) return
    setSaving(true)
    try {
      const ticket = await raiseTicket(
        {
          category,
          subject: subject.trim(),
          body: body.trim(),
          urgent,
          context: {
            page,
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            language: t.lang,
            release: (import.meta.env.VITE_RELEASE as string | undefined) ?? null,
          },
          file,
        },
        key,
      )
      toast.success(t('form.done'), { description: t('form.doneBody', { number: ticket.number }) })
      onRaised(ticket)
      onOpenChange(false)
    } catch (error) {
      toast.error(t('form.failed'), { description: helpErrorText(t, error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('form.title')}
      description={t('form.description')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('form.cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {t('form.submit')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label={t('form.category')} htmlFor="ticket-category">
          <Select value={category} onValueChange={(v) => setCategory(v as TicketCategory)}>
            <SelectTrigger id="ticket-category" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TICKET_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {t(`category.${c}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label={t('form.subject')} htmlFor="ticket-subject" error={subjectError}>
          <Input
            id="ticket-subject"
            value={subject}
            maxLength={TICKET_SUBJECT_MAX}
            onChange={(e) => setSubject(e.target.value)}
            placeholder={t('form.subjectPlaceholder')}
            aria-invalid={Boolean(subjectError)}
          />
        </Field>
        <Field label={t('form.body')} htmlFor="ticket-body" error={bodyError}>
          <Textarea
            id="ticket-body"
            rows={6}
            value={body}
            maxLength={TICKET_BODY_MAX}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t('form.bodyPlaceholder')}
            aria-invalid={Boolean(bodyError)}
          />
        </Field>
        <AttachmentPicker
          t={t}
          file={file}
          error={fileError}
          disabled={saving}
          onPick={(picked, problem) => {
            setFile(picked)
            setFileError(problem === 'type' ? t('attach.err.type') : problem === 'size' ? t('attach.err.size') : undefined)
          }}
        />
        <label className="flex cursor-pointer items-start gap-3 text-sm text-ink">
          <Checkbox checked={urgent} onCheckedChange={(v) => setUrgent(v === true)} className="mt-0.5" />
          <span className="font-medium">{t('form.urgent')}</span>
        </label>
        <p className="flex items-start gap-2 rounded-card bg-paper2 p-3 text-xs text-ink2">
          <Info className="mt-0.5 size-3.5 shrink-0 text-ink3" aria-hidden />
          {t('form.contextNote')}
        </p>
      </div>
    </SidePanel>
  )
}
