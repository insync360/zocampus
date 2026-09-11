import { useState, type ReactNode } from 'react'
import { FileImage, Paperclip, X } from 'lucide-react'
import { formatDate, formatRelativeDay, parseISODate } from '@/lib/format'
import { DEMO_HOMEWORK_ATTACHMENT, getSubject, sectionLabel, subjectShort, TODAY_ISO, TOMORROW_ISO, type Homework } from '@/mock'
import { useDataStore } from '@/store'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

interface PostHomeworkPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  sectionId: string
  /** Subjects the teacher teaches in this section. */
  subjectIds: string[]
  defaultSubjectId: string
  teacherId: string
  onPosted: (hw: Homework) => void
}

/** "Post homework" form. The draft survives Cancel; a successful post clears it. */
export function PostHomeworkPanel({ open, onOpenChange, sectionId, subjectIds, defaultSubjectId, teacherId, onPosted }: PostHomeworkPanelProps) {
  const addHomework = useDataStore((s) => s.addHomework)
  const [subjectId, setSubjectId] = useState(defaultSubjectId)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [dueDate, setDueDate] = useState(TOMORROW_ISO)
  const [attachment, setAttachment] = useState<string | null>(null)
  const [tried, setTried] = useState(false)

  const titleError = tried && !title.trim() ? 'Add a title so parents know what to do.' : undefined
  const dueError = !dueDate ? 'Pick a due date.' : dueDate < TODAY_ISO ? 'The due date can’t be in the past.' : undefined
  const rel = dueDate ? formatRelativeDay(dueDate, TODAY_ISO) : ''
  const dueHint = dueDate ? `${formatDate(parseISODate(dueDate))}${rel === 'today' || rel === 'tomorrow' ? ` · ${rel}` : ''}` : undefined

  function post() {
    setTried(true)
    if (!title.trim() || dueError) return
    const hw = addHomework({
      sectionId,
      subjectId,
      teacherId,
      title: title.trim(),
      description: description.trim(),
      dueDate,
      ...(attachment ? { attachmentName: attachment } : {}),
    })
    toast.success('Homework posted', {
      description: `${sectionLabel(sectionId)} ${subjectShort(subjectId)} · Due ${formatRelativeDay(dueDate, TODAY_ISO)} · Parents can see it now`,
    })
    setTitle('')
    setDescription('')
    setDueDate(TOMORROW_ISO)
    setAttachment(null)
    setTried(false)
    onPosted(hw)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Post homework"
      description={`${sectionLabel(sectionId)} · Parents see it in their app as soon as you post`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={post}>Post</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="Subject" htmlFor="hw-subject">
          <Select value={subjectId} onValueChange={setSubjectId}>
            <SelectTrigger id="hw-subject" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {subjectIds.map((id) => (
                <SelectItem key={id} value={id}>
                  {getSubject(id)?.name ?? id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <Field label="Title" htmlFor="hw-title" error={titleError}>
          <Input
            id="hw-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Exercise 4.3, questions 1 to 6"
            aria-invalid={Boolean(titleError)}
            aria-describedby={titleError ? 'hw-title-error' : undefined}
          />
        </Field>

        <Field label="Description" optional htmlFor="hw-description">
          <Textarea
            id="hw-description"
            rows={4}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What should students do? Mention pages, questions or materials."
          />
        </Field>

        <Field label="Due date" htmlFor="hw-due" error={dueError} hint={dueHint}>
          <Input
            id="hw-due"
            type="date"
            min={TODAY_ISO}
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="w-48"
            aria-invalid={Boolean(dueError)}
            aria-describedby={dueError ? 'hw-due-error' : 'hw-due-hint'}
          />
        </Field>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-ink">
            Attachment <span className="font-normal text-ink3">· Optional</span>
          </p>
          {attachment ? (
            <div className="flex max-w-sm items-center gap-3 rounded-card border border-line bg-paper2/60 p-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-aca-tint text-aca">
                <FileImage className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink">{attachment}</span>
                <span className="block text-xs text-ink3">Image · attached</span>
              </span>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${attachment}`} onClick={() => setAttachment(null)}>
                <X />
              </Button>
            </div>
          ) : (
            <Button type="button" variant="outline" className="self-start" onClick={() => setAttachment(DEMO_HOMEWORK_ATTACHMENT)}>
              <Paperclip />
              Attach file
            </Button>
          )}
        </div>
      </div>
    </SidePanel>
  )
}

function Field({ label, htmlFor, optional, hint, error, children }: { label: string; htmlFor: string; optional?: boolean; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={htmlFor} className="text-ink">
        {label}
        {optional && <span className="font-normal text-ink3">· Optional</span>}
      </Label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} className="text-xs font-medium text-bad">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${htmlFor}-hint`} className="text-xs text-ink3">
            {hint}
          </p>
        )
      )}
    </div>
  )
}
