import { useRef, useState, type ReactNode } from 'react'
import { FileImage, Paperclip, X } from 'lucide-react'
import { formatDate, formatRelativeDay, parseISODate, relativeDay } from '@/lib/format'
import { useT } from '@/i18n'
import { addDaysISO, HOMEWORK_ATTACHMENT_TYPES } from '@shared/learning'
import { DEMO_HOMEWORK_ATTACHMENT, getSubject, learningToday, sectionLabel, subjectShort, type Homework } from '@/mock'
import { newIdempotencyKey } from '@/lib/api'
import { useDataSource } from '@/data/source'
import { homeworkFileProblem, useLearningActions } from '@/data/learning/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useYearWriteBlock } from '@/data/years/mode'
import { YearLockHint } from '@/components/app'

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
  const yearLock = useYearWriteBlock()
  const t = useT('teacher')
  const c = useT('common')
  const { addHomework } = useLearningActions()
  const fromApi = useDataSource() === 'api'
  // The school's day: the demo's fixed day, or the server's date for a real school (Prompt 24).
  const today = learningToday()
  const tomorrow = addDaysISO(today, 1)
  const [subjectId, setSubjectId] = useState(defaultSubjectId)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [dueDate, setDueDate] = useState(tomorrow)
  const [attachment, setAttachment] = useState<string | null>(null)
  // An API session uploads a real file (PDF, JPG or PNG up to 10 MB); the mock keeps the demo chip.
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | undefined>()
  const fileInput = useRef<HTMLInputElement>(null)
  const [tried, setTried] = useState(false)
  const [posting, setPosting] = useState(false)
  // One idempotency key per draft: a retried post is the same write; a successful post starts a new draft.
  const [postKey, setPostKey] = useState(newIdempotencyKey)

  const titleError = tried && !title.trim() ? t('hw.errTitle') : undefined
  const dueError = !dueDate ? t('hw.errDue') : dueDate < today ? t('hw.errPast') : undefined
  // Compare the relative day, never its (translated) text.
  const rel = dueDate ? relativeDay(dueDate, today) : null
  const dueHint = dueDate
    ? `${formatDate(parseISODate(dueDate))}${rel === 'today' || rel === 'tomorrow' ? ` · ${formatRelativeDay(dueDate, today)}` : ''}`
    : undefined

  function pickFile(picked: File | undefined) {
    if (!picked) return
    const problem = homeworkFileProblem(picked)
    if (problem) {
      setFileError(problem === 'size' ? t('hw.fileSize') : t('hw.fileType'))
      return
    }
    setFileError(undefined)
    setFile(picked)
    setAttachment(picked.name)
  }

  function removeAttachment() {
    setAttachment(null)
    setFile(null)
    setFileError(undefined)
  }

  async function post() {
    setTried(true)
    if (!title.trim() || dueError || posting) return
    setPosting(true)
    try {
      const hw = await addHomework(
        {
          sectionId,
          subjectId,
          teacherId,
          title: title.trim(),
          description: description.trim(),
          dueDate,
          ...(attachment ? { attachmentName: attachment } : {}),
          ...(file ? { file } : {}),
        },
        { idempotencyKey: postKey },
      )
      toast.success(t('hw.postedToast'), {
        description: t('hw.postedDesc', { class: `${sectionLabel(sectionId)} ${subjectShort(subjectId)}`, due: formatRelativeDay(dueDate, today) }),
      })
      setTitle('')
      setDescription('')
      setDueDate(tomorrow)
      removeAttachment()
      setTried(false)
      setPostKey(newIdempotencyKey())
      onPosted(hw)
    } catch (error) {
      toast.error(t('hw.postFailed'), { description: actionErrorMessage(error) })
    } finally {
      setPosting(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('postHomework')}
      description={t('hw.panelDesc', { section: sectionLabel(sectionId) })}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {c('cancel')}
          </Button>
          <YearLockHint lock={yearLock} />
          <Button onClick={post} disabled={posting || yearLock.blocked}>
            {t('hw.post')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label={c('subject')} htmlFor="hw-subject">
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

        <Field label={t('hw.title')} htmlFor="hw-title" error={titleError}>
          <Input
            id="hw-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('hw.titlePlaceholder')}
            aria-invalid={Boolean(titleError)}
            aria-describedby={titleError ? 'hw-title-error' : undefined}
          />
        </Field>

        <Field label={t('hw.description')} optional htmlFor="hw-description">
          <Textarea id="hw-description" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('hw.descPlaceholder')} />
        </Field>

        <Field label={t('hw.dueDate')} htmlFor="hw-due" error={dueError} hint={dueHint}>
          <Input
            id="hw-due"
            type="date"
            min={today}
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="w-48"
            aria-invalid={Boolean(dueError)}
            aria-describedby={dueError ? 'hw-due-error' : 'hw-due-hint'}
          />
        </Field>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-ink">
            {t('hw.attachment')} <span className="font-normal text-ink3">· {t('optional')}</span>
          </p>
          {attachment ? (
            <div className="flex max-w-sm items-center gap-3 rounded-card border border-line bg-paper2/60 p-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-aca-tint text-aca">
                <FileImage className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink" title={attachment}>
                  {attachment}
                </span>
                <span className="block text-xs text-ink3">{file ? t('hw.fileAttached') : t('hw.imageAttached')}</span>
              </span>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={t('hw.remove', { name: attachment })} onClick={removeAttachment}>
                <X />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="self-start"
              onClick={() => (fromApi ? fileInput.current?.click() : setAttachment(DEMO_HOMEWORK_ATTACHMENT))}
            >
              <Paperclip />
              {t('hw.attach')}
            </Button>
          )}
          {fromApi && (
            <input
              ref={fileInput}
              type="file"
              className="hidden"
              accept={HOMEWORK_ATTACHMENT_TYPES.join(',')}
              onChange={(e) => {
                pickFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          )}
          {fileError && <p className="text-xs font-medium text-bad">{fileError}</p>}
        </div>
      </div>
    </SidePanel>
  )
}

function Field({ label, htmlFor, optional, hint, error, children }: { label: string; htmlFor: string; optional?: boolean; hint?: string; error?: string; children: ReactNode }) {
  const t = useT('teacher')
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={htmlFor} className="text-ink">
        {label}
        {optional && <span className="font-normal text-ink3">· {t('optional')}</span>}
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
