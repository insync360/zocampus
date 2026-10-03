import { useEffect, useRef, useState, type DragEvent } from 'react'
import { FileSpreadsheet, Upload, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/lib/format'
import { IMPORT_COLUMNS, IMPORT_FIELDS, IMPORT_FILE, importSample, validateImportRow, type ImportRow } from '@/mock'
import { useDataStore } from '@/store'
import { useDataSource } from '@/data/source'
import { Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ServerImportDialog } from '../imports/ServerImportDialog'

const STEPS = ['Upload', 'Match columns', 'Preview']
const SKIP = '__skip'
type FieldKey = (typeof IMPORT_FIELDS)[number]['key']
const defaultMapping = () => Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, f.defaultColumn])) as Record<FieldKey, string>

/**
 * Import from Excel. A signed-in school imports through the API (ServerImportDialog: real files, a dry run on the
 * server, commit and undo; Prompt 10); the demo (a dev-switcher session) keeps the sample-file dialog below unchanged.
 */
export function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const source = useDataSource()
  return source === 'api' ? (
    <ServerImportDialog kind="students" open={open} onOpenChange={onOpenChange} />
  ) : (
    <MockImportDialog open={open} onOpenChange={onOpenChange} />
  )
}

/** The demo: upload (the sample file) → match columns → preview with row errors → import the valid rows. */
function MockImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const importStudents = useDataStore((s) => s.importStudents)
  const [step, setStep] = useState(0)
  const [file, setFile] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [mapping, setMapping] = useState(defaultMapping)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [tried, setTried] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setStep(0)
    setFile(null)
    setMapping(defaultMapping())
    setErrorsOnly(false)
    setTried(false)
  }, [open])

  // Each of our fields reads the file column it's matched to (the sample's columns line up with IMPORT_FIELDS by default).
  const fieldOfColumn = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.defaultColumn, f.key])) as Record<string, FieldKey>
  const rows: ImportRow[] = importSample.map((r) => {
    const mapped = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, mapping[f.key] === SKIP ? '' : r[fieldOfColumn[mapping[f.key]]]])) as Record<FieldKey, string>
    return { ...mapped, rowNo: r.rowNo, error: validateImportRow(mapped) }
  })
  const valid = rows.filter((r) => !r.error)
  const broken = rows.filter((r) => r.error)

  const used = Object.values(mapping).filter((c) => c !== SKIP)
  const mappingError = IMPORT_FIELDS.some((f) => f.required && mapping[f.key] === SKIP)
    ? 'Match every required field to a column.'
    : new Set(used).size !== used.length
      ? 'Each column can be matched to one field only.'
      : ''

  function pickFile() {
    setFile(IMPORT_FILE.name)
  }
  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragging(false)
    pickFile()
  }

  function next() {
    if (step === 0 && !file) {
      setTried(true)
      return
    }
    if (step === 1 && mappingError) {
      setTried(true)
      return
    }
    setTried(false)
    setStep(step + 1)
  }

  function runImport() {
    const count = importStudents(valid)
    onOpenChange(false)
    if (count === 0) {
      toast.info('Nothing new to import', { description: 'These admission numbers are already on School OS.' })
      return
    }
    toast.success(`${formatNumber(count)} students imported`, {
      description: broken.length ? `Fix ${broken.length === 1 ? 'row' : 'rows'} ${broken.map((r) => r.rowNo).join(' and ')} in the file and import it again.` : undefined,
    })
  }

  const preview = errorsOnly ? broken : rows

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Import students from Excel"
      description={step === 0 ? 'Upload a spreadsheet with one student per row.' : step === 1 ? 'Tell us which column holds each field.' : `${IMPORT_FILE.name} · ${rows.length} rows`}
      steps={STEPS}
      currentStep={step}
      footer={
        <>
          <Button variant="outline" onClick={() => (step === 0 ? onOpenChange(false) : setStep(step - 1))}>
            {step === 0 ? 'Cancel' : 'Back'}
          </Button>
          {step < 2 ? (
            <Button onClick={next}>Next</Button>
          ) : (
            <Button onClick={runImport} disabled={valid.length === 0}>
              Import {formatNumber(valid.length)}
            </Button>
          )}
        </>
      }
    >
      {step === 0 && (
        <div className="flex flex-col gap-3">
          {file ? (
            <div className="flex items-center gap-3 rounded-card border border-line px-4 py-3">
              <span className="flex size-10 items-center justify-center rounded-control bg-fin-tint text-fin">
                <FileSpreadsheet className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink">{file}</span>
                <span className="block text-xs text-ink3">
                  Sheet “{IMPORT_FILE.sheet}” · {importSample.length} rows · {IMPORT_COLUMNS.length} columns
                </span>
              </span>
              <Button variant="ghost" size="icon-sm" aria-label="Remove file" onClick={() => setFile(null)}>
                <X />
              </Button>
            </div>
          ) : (
            <label
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={cn(
                'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed px-6 py-10 text-center transition-colors focus-within:ring-2 focus-within:ring-role',
                dragging ? 'border-role bg-role-tint' : tried ? 'border-bad/50 bg-paper' : 'border-line bg-paper hover:bg-paper2',
              )}
            >
              <Upload className="size-7 text-ink3" aria-hidden />
              <span className="text-sm font-semibold text-ink">Drop an Excel or CSV file here, or choose a file</span>
              <span className="text-xs text-ink3">.xlsx, .xls or .csv, up to 5 MB. This demo always reads the sample file.</span>
              <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" className="sr-only" onChange={pickFile} />
            </label>
          )}
          {tried && !file && <p className="text-xs font-medium text-bad">Choose a file to continue.</p>}
          <button type="button" className="self-start rounded-sm text-sm font-semibold text-role hover:underline" onClick={() => toast.success('Template downloaded', { description: 'student-import-template.xlsx' })}>
            Download the template
          </button>
        </div>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-ink3">
                <th scope="col" className="py-2 font-semibold">School OS field</th>
                <th scope="col" className="py-2 font-semibold">Your column</th>
                <th scope="col" className="py-2 font-semibold">First row</th>
              </tr>
            </thead>
            <tbody>
              {IMPORT_FIELDS.map((f) => (
                <tr key={f.key} className="border-t border-line">
                  <td className="py-2 pr-3 font-semibold text-ink">
                    {f.label}
                    {f.required ? '' : <span className="font-normal text-ink3"> (optional)</span>}
                  </td>
                  <td className="py-2 pr-3">
                    <Select value={mapping[f.key]} onValueChange={(v) => setMapping((m) => ({ ...m, [f.key]: v }))}>
                      <SelectTrigger aria-label={`Column for ${f.label}`} className="w-52" aria-invalid={Boolean(tried && f.required && mapping[f.key] === SKIP)}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {IMPORT_COLUMNS.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                        <SelectItem value={SKIP}>Don’t import</SelectItem>
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="py-2 text-ink3">{mapping[f.key] === SKIP ? '—' : importSample[0][fieldOfColumn[mapping[f.key]]]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {tried && mappingError && <p className="text-xs font-medium text-bad">{mappingError}</p>}
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill variant="good">{formatNumber(valid.length)} valid</StatusPill>
            {broken.length > 0 && <StatusPill variant="bad">{broken.length} need fixing</StatusPill>}
            <Label className="ml-auto flex cursor-pointer items-center gap-2 text-sm font-normal text-ink2">
              <Switch checked={errorsOnly} onCheckedChange={setErrorsOnly} />
              Show only rows that need fixing
            </Label>
          </div>
          <div className="max-h-80 overflow-auto rounded-card border border-line">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead className="sticky top-0 bg-paper2 text-left text-xs text-ink2">
                <tr>
                  {['Row', 'Student', 'Class', 'Date of birth', 'Guardian', 'Mobile', 'Adm no'].map((h) => (
                    <th key={h} scope="col" className="h-9 px-3 font-bold whitespace-nowrap shadow-[inset_0_-1px_0_var(--color-line)]">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.map((r) => (
                  <tr key={r.rowNo} className={cn(r.error && 'bg-bad/[0.08]')}>
                    <td className="border-b border-line px-3 py-2 align-top text-ink3 tabular-nums">{r.rowNo}</td>
                    <td className="border-b border-line px-3 py-2 align-top">
                      <span className="font-semibold whitespace-nowrap text-ink">
                        {r.firstName} {r.lastName}
                      </span>
                      {r.error && <span className="mt-0.5 block text-xs font-medium text-bad">{r.error}</span>}
                    </td>
                    <td className="border-b border-line px-3 py-2 align-top whitespace-nowrap">
                      {r.className}-{r.sectionName}
                    </td>
                    <td className="border-b border-line px-3 py-2 align-top whitespace-nowrap tabular-nums">{r.dob}</td>
                    <td className="border-b border-line px-3 py-2 align-top whitespace-nowrap">{r.guardianName}</td>
                    <td className="border-b border-line px-3 py-2 align-top whitespace-nowrap tabular-nums">{r.guardianPhone}</td>
                    <td className="border-b border-line px-3 py-2 align-top whitespace-nowrap text-ink2 tabular-nums">{r.admissionNo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-ink3">Rows that need fixing are skipped. Fix them in the file and import it again.</p>
        </div>
      )}
    </Dialog>
  )
}
