import { useRef, useState } from 'react'
import { Download, FileSpreadsheet, Upload, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'
import { fullName, MARKS_IMPORT_FILE, sectionLabel, type MarksImportRow, type Student } from '@/mock'
import { Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { useDataSource } from '@/data/source'
import { useExamsActions } from '@/data/exams/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { downloadText } from '@/data/imports/api'
import { csvCell } from '@shared/import-rules'

interface MarksImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  examId: string
  sectionId: string
  subjectId: string
  max: number
  /** The class, for the template (roll, name, a blank marks column). */
  roster: Student[]
  onImport: (rows: MarksImportRow[]) => void
}

/**
 * Upload → Preview (parsed rows with errors highlighted) → import the valid rows. In a mock session the dropzone
 * pretends to read the demo's sheet; in an API session (Prompt 25) the teacher picks a real .xlsx or .csv, the server
 * reads it and matches it to the class, and the same preview flags the rows to fix.
 */
export function MarksImportDialog({ open, onOpenChange, examId, sectionId, subjectId, max, roster, onImport }: MarksImportDialogProps) {
  const t = useT('marks')
  const c = useT('common')
  const fromApi = useDataSource() === 'api'
  const { previewMarksImport } = useExamsActions()
  const inputRef = useRef<HTMLInputElement>(null)
  const [step, setStep] = useState<0 | 1>(0)
  const [fileChosen, setFileChosen] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [dragging, setDragging] = useState(false)
  const [reading, setReading] = useState(false)
  const [preview, setPreview] = useState<{ fileName: string; rows: MarksImportRow[] }>({ fileName: MARKS_IMPORT_FILE, rows: [] })

  const fileName = fromApi ? (file?.name ?? '') : MARKS_IMPORT_FILE
  const rows = step === 1 ? preview.rows : []
  const valid = rows.filter((r) => !r.error && r.studentId)
  const problems = rows.filter((r) => r.error || !r.studentId)
  /** The row's problem in the active language (the mock sheet's messages are English; rebuild them from the row). */
  const errorText = (r: MarksImportRow) => {
    switch (r.errorCode) {
      case 'not_a_mark':
        return t('import.error.notAMark', { value: r.marksText ?? '', max })
      case 'blank':
        return t('import.error.blank', { roll: r.rollNo })
      case 'duplicate':
        return t('import.error.duplicate', { roll: r.rollNo })
      case 'over_max':
        return t('import.error.overMax', { marks: r.marks, max })
      default:
        return !r.studentId ? t('import.error.notFound', { roll: r.rollNo }) : t('import.error.overMax', { marks: r.marks, max })
    }
  }
  /** What the marks cell held: the marks, "AB", or the text that isn't a mark. */
  const marksCell = (r: MarksImportRow) => (r.absent ? 'AB' : r.errorCode === 'not_a_mark' || r.errorCode === 'blank' ? (r.marksText ?? '') : String(r.marks))

  function choose(picked: File | null | undefined) {
    if (fromApi) {
      if (!picked) return
      setFile(picked)
    }
    setFileChosen(true)
  }

  async function toPreview() {
    if (reading) return
    setReading(true)
    try {
      setPreview(await previewMarksImport({ examId, sectionId, subjectId, file }))
      setStep(1)
    } catch (error) {
      toast.error(t('import.readFailed'), { description: actionErrorMessage(error) })
    } finally {
      setReading(false)
    }
  }

  function downloadTemplate() {
    if (fromApi) {
      const lines = [['Roll no', 'Student name', `Marks (out of ${max})`], ...roster.map((s) => [String(s.rollNo), fullName(s), ''])] // i18n-ignore
      // csvCell quotes and keeps a name that looks like a formula ("=HYPERLINK(...)") as text (Prompt 36).
      downloadText(`Marks-${sectionLabel(sectionId)}.csv`, lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n')
    }
    toast.success(t('import.templateToast'), { description: t('import.templateDesc') })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      steps={[t('import.steps.upload'), t('import.steps.preview')]}
      currentStep={step}
      title={t('import.title')}
      description={
        step === 0
          ? t('import.desc.upload', { section: sectionLabel(sectionId), max })
          : t('import.desc.preview', { rows: rows.length, file: preview.fileName, ready: valid.length, problems: problems.length })
      }
      footer={
        step === 0 ? (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {c('cancel')}
            </Button>
            <Button disabled={!fileChosen || reading} onClick={toPreview}>
              {t('import.previewAction')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={() => setStep(0)}>
              {c('back')}
            </Button>
            <Button
              disabled={!valid.length}
              onClick={() => {
                onImport(rows)
                onOpenChange(false)
              }}
            >
              {t('import.importValid', { count: valid.length })}
            </Button>
          </>
        )
      }
    >
      {step === 0 ? (
        <div className="flex flex-col gap-3">
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              choose(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          {fileChosen ? (
            <div className="flex items-center gap-3 rounded-card border border-line bg-paper2/60 p-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-fin-tint text-fin">
                <FileSpreadsheet className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink" title={fileName}>
                  {fileName}
                </span>
                <span className="block text-xs text-ink3">{t('import.ready')}</span>
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('import.removeFile', { file: fileName })}
                onClick={() => {
                  setFileChosen(false)
                  setFile(null)
                }}
              >
                <X />
              </Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => (fromApi ? inputRef.current?.click() : choose(null))}
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                choose(e.dataTransfer.files?.[0] ?? null)
              }}
              className={cn(
                'flex w-full cursor-pointer flex-col items-center gap-2 rounded-card border-2 border-dashed px-6 py-10 text-center',
                dragging ? 'border-role bg-role-tint' : 'border-line bg-paper2/50 hover:border-role hover:bg-role-tint',
              )}
            >
              <Upload className="size-6 text-ink3" aria-hidden />
              <span className="text-sm font-semibold text-ink">{t('import.drop')}</span>
              <span className="text-xs text-ink3">{t('import.browse')}</span>
            </button>
          )}
          <Button variant="link" className="self-start px-0" onClick={downloadTemplate}>
            <Download />
            {t('import.template')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {problems.length > 0 && (
            <ul className="space-y-1.5 rounded-card border border-line p-3" aria-label={t('import.problemsAria')}>
              {problems.map((r, i) => (
                <li key={`${r.rollNo}-${i}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink2">
                  <StatusPill variant="bad" size="sm">
                    {t('import.row', { roll: r.rollNo })}
                  </StatusPill>
                  {errorText(r)}
                  <span className="text-ink3">· {t('import.skipped')}</span>
                </li>
              ))}
            </ul>
          )}
          <table className="w-full text-sm">
            <caption className="sr-only">{t('import.caption', { file: preview.fileName })}</caption>
            <thead className="sticky top-0 bg-paper">
              <tr className="text-left text-xs text-ink3">
                <th scope="col" className="w-14 py-2 pr-3 text-right font-semibold">
                  {c('roll')}
                </th>
                <th scope="col" className="py-2 font-semibold">
                  {t('import.col.name')}
                </th>
                <th scope="col" className="w-20 py-2 text-right font-semibold">
                  {c('marks')}
                </th>
                <th scope="col" className="w-52 py-2 pl-4 font-semibold">
                  {t('import.col.check')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.rollNo}-${i}`} className={cn('border-t border-line', r.error && 'bg-bad/[0.06]')} data-import-error={r.error ? 'true' : undefined}>
                  <td className="py-1.5 pr-3 text-right text-ink2 tabular-nums">{r.rollNo}</td>
                  <td className="py-1.5 text-ink">{r.name}</td>
                  <td className="py-1.5 text-right tabular-nums">
                    <span className="font-semibold text-ink">{marksCell(r)}</span>
                    <span className="text-ink3">/{max}</span>
                  </td>
                  <td className="py-1.5 pl-4">
                    {r.error ? (
                      <span className="text-xs font-semibold text-bad">{errorText(r)}</span>
                    ) : (
                      <StatusPill variant="good" size="sm">
                        {t('import.pillReady')}
                      </StatusPill>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  )
}
