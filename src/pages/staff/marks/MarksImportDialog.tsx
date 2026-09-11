import { useState } from 'react'
import { Download, FileSpreadsheet, Upload, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'
import { getMarksImportPreview, MARKS_IMPORT_FILE, sectionLabel, type MarksImportRow } from '@/mock'
import { Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

interface MarksImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  examId: string
  sectionId: string
  subjectId: string
  max: number
  onImport: (rows: MarksImportRow[]) => void
}

/** Upload (a mock dropzone) → Preview (parsed rows with errors highlighted) → import the valid rows. */
export function MarksImportDialog({ open, onOpenChange, examId, sectionId, subjectId, max, onImport }: MarksImportDialogProps) {
  const t = useT('marks')
  const c = useT('common')
  const [step, setStep] = useState<0 | 1>(0)
  const [fileChosen, setFileChosen] = useState(false)
  const [dragging, setDragging] = useState(false)

  const rows = step === 1 ? getMarksImportPreview(examId, sectionId, subjectId) : []
  const valid = rows.filter((r) => !r.error && r.studentId)
  const problems = rows.filter((r) => r.error || !r.studentId)
  // The mock sheet's messages are English; rebuild them from the row: an unmatched roll, or marks above the paper's max.
  const errorText = (r: MarksImportRow) =>
    !r.studentId ? t('import.error.notFound', { roll: r.rollNo }) : t('import.error.overMax', { marks: r.marks, max })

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
          : t('import.desc.preview', { rows: rows.length, file: MARKS_IMPORT_FILE, ready: valid.length, problems: problems.length })
      }
      footer={
        step === 0 ? (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {c('cancel')}
            </Button>
            <Button disabled={!fileChosen} onClick={() => setStep(1)}>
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
          {fileChosen ? (
            <div className="flex items-center gap-3 rounded-card border border-line bg-paper2/60 p-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-fin-tint text-fin">
                <FileSpreadsheet className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink" title={MARKS_IMPORT_FILE}>
                  {MARKS_IMPORT_FILE}
                </span>
                <span className="block text-xs text-ink3">{t('import.ready')}</span>
              </span>
              <Button variant="ghost" size="icon-sm" aria-label={t('import.removeFile', { file: MARKS_IMPORT_FILE })} onClick={() => setFileChosen(false)}>
                <X />
              </Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setFileChosen(true)}
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                setFileChosen(true)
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
          <Button
            variant="link"
            className="self-start px-0"
            onClick={() => toast.success(t('import.templateToast'), { description: t('import.templateDesc') })}
          >
            <Download />
            {t('import.template')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {problems.length > 0 && (
            <ul className="space-y-1.5 rounded-card border border-line p-3" aria-label={t('import.problemsAria')}>
              {problems.map((r) => (
                <li key={r.rollNo} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink2">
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
            <caption className="sr-only">{t('import.caption', { file: MARKS_IMPORT_FILE })}</caption>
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
              {rows.map((r) => (
                <tr key={r.rollNo} className={cn('border-t border-line', r.error && 'bg-bad/[0.06]')} data-import-error={r.error ? 'true' : undefined}>
                  <td className="py-1.5 pr-3 text-right text-ink2 tabular-nums">{r.rollNo}</td>
                  <td className="py-1.5 text-ink">{r.name}</td>
                  <td className="py-1.5 text-right tabular-nums">
                    <span className="font-semibold text-ink">{r.marks}</span>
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
