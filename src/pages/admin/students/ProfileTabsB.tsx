import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Award, Download, FileText, Pencil, Plus, Printer, Upload } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { instalmentRemaining } from '@/lib/fees'
import { formatDate, formatINR, parseISODate } from '@/lib/format'
import {
  CERTIFICATE_TYPES,
  DOCUMENT_TYPES,
  fullName,
  getFeeAccount,
  getFeeLedger,
  getIssuedCertificates,
  getStudentDocuments,
  getStudentHealth,
  getStudentTimeline,
  INCIDENT_CATEGORIES,
  nextCertificateSerial,
  school,
  schoolSections,
  TEACHER_REMARK_CATEGORIES,
  TODAY_ISO,
  type CertificateType,
  type FeeInstalment,
  type LedgerRow,
  type NoteCategory,
  type Student,
  type StudentDocument,
  type StudentHealth,
} from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { actionErrorMessage, usePeopleActions } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { openFetchedLink } from '@/data/openLink'
import { LoadGate } from '@/data/LoadGate'
import { useChildFeeAccountLoader } from '@/data/fees/counter-loaders'
import { AttachmentPreview, DataTable, EmptyState, SectionCard, SidePanel, StatTileLight, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { CertificatePreviewDialog } from './CertificateDialogs'
import { categoryVariant, Field, useStaffName } from './studentsUi'

const day = (iso: string) => formatDate(parseISODate(iso))

// ── Fees ──────────────────────────────────────────────────────────────────────
function instalmentStatus(i: FeeInstalment): { label: string; variant: StatusKey } {
  if (i.status === 'paid') return { label: 'Paid', variant: 'good' }
  if ((i.paidAmount ?? 0) > 0) return { label: 'Part paid', variant: 'warn' }
  if (i.dueDate < TODAY_ISO) return { label: 'Overdue', variant: 'bad' }
  return { label: 'Due', variant: 'warn' }
}

/** The fee account and its ledger (Prompt 18: in an API session, the account's own ledger from the API). */
export function FeesTab({ student }: { student: Student }) {
  const loader = useChildFeeAccountLoader(student.id)
  return (
    <LoadGate loader={loader}>
      <FeesTabBody student={student} />
    </LoadGate>
  )
}

function FeesTabBody({ student }: { student: Student }) {
  useLiveData()
  const navigate = useNavigate()
  const account = getFeeAccount(student.id)
  if (!account) {
    const cls = schoolSections.find((s) => s.id === student.sectionId)?.className
    return (
      <EmptyState
        module="fin"
        title="No fee account yet"
        description={`Class ${cls} has no fee structure yet. Set one up in Fees to bill this student.`}
        action={{ label: 'Open fees', onClick: () => navigate('/admin/fees') }}
      />
    )
  }
  const ledger = getFeeLedger(student.id)
  // The plan's instalments (an API account also lists late fees and balances brought forward as dues).
  const plan = account.instalments.filter((i) => (i.kind ?? 'instalment') === 'instalment')
  const concession = account.concessions.reduce((s, c) => s + c.amount, 0)
  const nextDue = account.instalments.find((i) => i.status !== 'paid')
  const collect = () => navigate(`/admin/fees?student=${student.id}`)

  const instalmentColumns: Column<FeeInstalment>[] = [
    { id: 'name', header: 'Instalment', accessor: (i) => i.name, cell: (i) => <span className="font-semibold">{i.name}</span> },
    { id: 'due', header: 'Due date', accessor: (i) => i.dueDate, cell: (i) => day(i.dueDate) },
    { id: 'amount', header: 'Amount', align: 'right', accessor: (i) => i.amount, cell: (i) => <span className="tabular-nums">{formatINR(i.amount)}</span> },
    {
      id: 'left',
      header: 'Still due',
      align: 'right',
      accessor: (i) => instalmentRemaining(i),
      cell: (i) => <span className="font-semibold tabular-nums">{instalmentRemaining(i) ? formatINR(instalmentRemaining(i)) : '—'}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      cell: (i) => {
        const s = instalmentStatus(i)
        return (
          <StatusPill variant={s.variant} size="sm">
            {s.label}
          </StatusPill>
        )
      },
    },
    { id: 'receipt', header: 'Receipt', cell: (i) => <span className="text-ink2 tabular-nums">{i.receiptNo ?? (i.status === 'paid' ? 'Before School OS' : '—')}</span> },
  ]

  const ledgerColumns: Column<LedgerRow>[] = [
    { id: 'date', header: 'Date', accessor: (r) => r.date, cell: (r) => day(r.date), width: '120px' },
    { id: 'particulars', header: 'Particulars', accessor: (r) => r.particulars },
    { id: 'debit', header: 'Debit', align: 'right', cell: (r) => (r.debit ? <span className="tabular-nums">{formatINR(r.debit)}</span> : '') },
    { id: 'credit', header: 'Credit', align: 'right', cell: (r) => (r.credit ? <span className="text-fin tabular-nums">{formatINR(r.credit)}</span> : '') },
    { id: 'balance', header: 'Balance', align: 'right', cell: (r) => <span className="font-semibold tabular-nums">{formatINR(r.balance)}</span> },
  ]

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTileLight module="fin" label="Annual fee" value={formatINR(account.annualFee)} sub={account.heads.map((h) => h.name).join(', ')} />
        <StatTileLight module="fin" label="Paid" value={formatINR(account.paid)} sub={`${plan.filter((i) => i.status === 'paid').length} of ${plan.length} instalments`} />
        <StatTileLight module="fin" label="Due" value={formatINR(account.due)} sub={nextDue ? `${nextDue.name} · ${day(nextDue.dueDate)}` : 'Nothing due'} />
        <StatTileLight module="fin" label="Concessions" value={formatINR(concession)} sub={account.concessions.map((c) => c.name).join(', ') || 'None'} />
      </div>

      <SectionCard
        title="Instalments"
        action={
          account.due > 0 ? (
            <Button size="sm" onClick={collect}>
              Collect fee
            </Button>
          ) : (
            <StatusPill variant="good">All fees paid</StatusPill>
          )
        }
      >
        <DataTable
          label="Instalments"
          data={account.instalments}
          columns={instalmentColumns}
          getRowId={(i) => i.name}
          pagination={false}
          controls={false}
          className="[&>div]:rounded-none [&>div]:border-0"
          emptyState={<EmptyState compact module="fin" title="No instalments" description="Instalments appear once the class fee structure has a payment plan." action={{ label: 'Open fees', onClick: () => navigate('/admin/fees?tab=structure') }} />}
        />
      </SectionCard>

      <SectionCard title="Ledger" aside={school.academicYear}>
        <DataTable
          label="Fee ledger"
          data={ledger}
          columns={ledgerColumns}
          getRowId={(r) => r.id}
          pagination={false}
          controls={false}
          emptyState={<EmptyState compact module="fin" title="No ledger entries yet" description="Fees charged and payments collected appear here." action={{ label: 'Collect fee', onClick: collect }} />}
          footerRow={{ particulars: 'Balance due', balance: <span className="tabular-nums">{formatINR(account.due)}</span> }}
          className="[&>div]:rounded-none [&>div]:border-0"
        />
      </SectionCard>
    </div>
  )
}

// ── Health ────────────────────────────────────────────────────────────────────
function InlineField({ label, value, onSave, validate, inputMode }: { label: string; value: string; onSave: (v: string) => void; validate?: (v: string) => string; inputMode?: 'numeric' | 'tel' | 'decimal' }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState('')
  useEffect(() => setDraft(value), [value])

  function commit() {
    const err = validate?.(draft.trim()) ?? ''
    setError(err)
    if (err) return
    if (draft.trim() !== value) onSave(draft.trim())
    setEditing(false)
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter') commit()
    if (e.key === 'Escape') {
      setDraft(value)
      setError('')
      setEditing(false)
    }
  }

  return (
    <div className="grid grid-cols-[140px_minmax(0,1fr)] items-start gap-3 px-5 py-3">
      <dt className="pt-2 text-sm text-ink3">{label}</dt>
      <dd>
        {editing ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Input aria-label={label} autoFocus inputMode={inputMode} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} aria-invalid={Boolean(error)} />
              <Button size="sm" onClick={commit}>
                Save
              </Button>
            </div>
            {error && <p className="text-xs font-medium text-bad">{error}</p>}
          </div>
        ) : (
          <button type="button" onClick={() => setEditing(true)} aria-label={`Edit ${label}`} className="group flex min-h-control w-full cursor-pointer items-center justify-between gap-2 rounded-control px-2 text-left text-sm font-semibold text-ink hover:bg-paper2">
            {value || <span className="font-normal text-ink3">Add</span>}
            <Pencil className="size-3.5 text-ink3 opacity-0 group-hover:opacity-100" aria-hidden />
          </button>
        )}
      </dd>
    </div>
  )
}

function MeasureCell({ value, unit, min, max, onSave, label }: { value: number | null; unit: string; min: number; max: number; onSave: (v: number | null) => void; label: string }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value == null ? '' : String(value))
  const [error, setError] = useState('')
  useEffect(() => setDraft(value == null ? '' : String(value)), [value])

  function commit() {
    const t = draft.trim()
    const n = Number(t)
    if (t && (!Number.isFinite(n) || n < min || n > max)) {
      setError(`${min}–${max} ${unit}`)
      return
    }
    setError('')
    setEditing(false)
    const next = t ? Math.round(n * 10) / 10 : null
    if (next !== value) onSave(next)
  }

  if (!editing) {
    return (
      <button type="button" aria-label={`Edit ${label}`} onClick={() => setEditing(true)} className="w-full cursor-pointer rounded-control px-2 py-1.5 text-right tabular-nums hover:bg-paper2">
        {value == null ? <span className="text-ink3">Add</span> : `${value} ${unit}`}
      </button>
    )
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <Input
        aria-label={label}
        autoFocus
        inputMode="decimal"
        className="h-9 w-28 text-right"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          if (e.key === 'Escape') setEditing(false)
        }}
        aria-invalid={Boolean(error)}
      />
      {error && <span className="text-xs font-medium text-bad">{error}</span>}
    </div>
  )
}

export function HealthTab({ student }: { student: Student }) {
  useLiveData()
  const { updateStudentHealth: update } = usePeopleActions()
  const h = getStudentHealth(student.id)
  const save = (patch: Partial<Omit<StudentHealth, 'studentId'>>, what: string) => {
    update(student.id, patch).then(
      () => toast.success('Health record saved', { description: what }),
      (error: unknown) => toast.error('Health record not saved', { description: actionErrorMessage(error) }),
    )
  }
  const setContact = (k: keyof StudentHealth['emergencyContact'], v: string, what: string) => save({ emergencyContact: { ...h.emergencyContact, [k]: v } }, what)
  const setMeasure = (term: string, k: 'heightCm' | 'weightKg', v: number | null) =>
    save({ measurements: h.measurements.map((m) => (m.term === term ? { ...m, [k]: v } : m)) }, `${term} ${k === 'heightCm' ? 'height' : 'weight'}`)
  const required = (v: string) => (v ? '' : 'This can’t be empty.')

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <SectionCard title="Medical" aside="Click a value to edit">
        <dl className="divide-y divide-line">
          <InlineField label="Blood group" value={h.bloodGroup} onSave={(v) => save({ bloodGroup: v }, `Blood group ${v}`)} validate={required} />
          <InlineField label="Allergies" value={h.allergies} onSave={(v) => save({ allergies: v }, 'Allergies')} validate={required} />
        </dl>
      </SectionCard>

      <SectionCard title="Emergency contact" aside="Other than the guardians">
        <dl className="divide-y divide-line">
          <InlineField label="Name" value={h.emergencyContact.name} onSave={(v) => setContact('name', v, 'Emergency contact name')} validate={required} />
          <InlineField label="Relation" value={h.emergencyContact.relation} onSave={(v) => setContact('relation', v, 'Emergency contact relation')} validate={required} />
          <InlineField
            label="Phone"
            inputMode="tel"
            value={h.emergencyContact.phone}
            onSave={(v) => setContact('phone', v, 'Emergency contact phone')}
            validate={(v) => (v.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').length === 10 ? '' : 'Enter a 10-digit mobile number.')}
          />
        </dl>
      </SectionCard>

      <SectionCard title="Height and weight" aside="Measured each term by the school nurse" className="col-span-2">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-paper2 text-xs text-ink2">
              <th scope="col" className="h-10 px-5 text-left font-bold">Term</th>
              <th scope="col" className="px-5 text-right font-bold">Height</th>
              <th scope="col" className="px-5 text-right font-bold">Weight</th>
              <th scope="col" className="px-5 text-right font-bold">BMI</th>
            </tr>
          </thead>
          <tbody>
            {h.measurements.map((m) => {
              const bmi = m.heightCm && m.weightKg ? Math.round((m.weightKg / (m.heightCm / 100) ** 2) * 10) / 10 : null
              return (
                <tr key={m.term} className="border-t border-line">
                  <th scope="row" className="h-row px-5 text-left font-semibold text-ink">
                    {m.term}
                  </th>
                  <td className="px-3">
                    <MeasureCell label={`${m.term} height`} value={m.heightCm} unit="cm" min={60} max={220} onSave={(v) => setMeasure(m.term, 'heightCm', v)} />
                  </td>
                  <td className="px-3">
                    <MeasureCell label={`${m.term} weight`} value={m.weightKg} unit="kg" min={10} max={150} onSave={(v) => setMeasure(m.term, 'weightKg', v)} />
                  </td>
                  <td className="px-5 text-right text-ink2 tabular-nums">{bmi ?? '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </SectionCard>
    </div>
  )
}

// ── Documents ─────────────────────────────────────────────────────────────────
function guessDocument(fileName: string) {
  if (/tc|transfer|leaving/i.test(fileName)) return 'TC from previous school'
  if (/birth/i.test(fileName)) return 'Birth certificate'
  if (/aadha?ar/i.test(fileName)) return 'Aadhaar'
  if (/photo|\.jpe?g$|\.png$/i.test(fileName)) return 'Photo'
  return fileName.replace(/\.[^.]+$/, '')
}

export function DocumentsTab({ student }: { student: Student }) {
  useLiveData()
  const { addStudentDocument: add, documentLink } = usePeopleActions()
  const source = useDataSource()
  // Documents have their own permission (Prompt 9): uploading is the office's (admin, front office).
  const canUpload = useCan('students.documents.edit')
  const canView = useCan('students.documents.view')
  const [preview, setPreview] = useState<StudentDocument | null>(null)
  const [dragging, setDragging] = useState(false)
  const target = useRef<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const docs = [...getStudentDocuments(student.id)].sort((a, b) => {
    const ia = DOCUMENT_TYPES.indexOf(a.name)
    const ib = DOCUMENT_TYPES.indexOf(b.name)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  })

  async function upload(files: File[]) {
    if (!files.length) return
    const chosen = target.current
    target.current = null
    const names: string[] = []
    try {
      for (const f of files) {
        const name = chosen ?? guessDocument(f.name)
        await add({ studentId: student.id, name, fileName: f.name, uploadedOn: TODAY_ISO, masked: name === 'Aadhaar' ? 'XXXX XXXX ••••' : undefined }, f)
        names.push(name)
      }
    } catch (error) {
      toast.error(names.length ? `${names.length} of ${files.length} documents uploaded` : 'Document not uploaded', { description: actionErrorMessage(error) })
      return
    }
    toast.success(files.length === 1 ? 'Document uploaded' : `${files.length} documents uploaded`, { description: names.join(', ') })
  }
  // An API session downloads the real file through a short-lived signed link; the mock has no files.
  const download =
    source === 'api' && preview
      ? () => openFetchedLink(() => documentLink('students', student.id, preview.id), (error) => toast.error('Download failed', { description: actionErrorMessage(error) }))
      : undefined
  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragging(false)
    void upload([...e.dataTransfer.files])
  }

  if (!canView)
    return <EmptyState module="stu" title="Documents are kept by the office" description="The admin, the principal and the front office can see a student's documents." />
  return (
    <div className="flex flex-col gap-4">
      <SectionCard title="Documents" aside={`${docs.filter((d) => d.uploadedOn).length} of ${docs.length} uploaded`}>
        <ul className="divide-y divide-line">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-4 px-5 py-3">
              <span className={cn('flex size-9 items-center justify-center rounded-control', d.uploadedOn ? 'bg-stu-tint text-stu' : 'bg-paper2 text-ink3')}>
                <FileText className="size-4.5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-ink">
                  {d.name}
                  {d.masked && <span className="ml-2 font-normal text-ink3 tabular-nums">{d.masked}</span>}
                </span>
                <span className="block truncate text-xs text-ink3">{d.uploadedOn ? `${d.fileName} · uploaded on ${day(d.uploadedOn)}` : 'Not uploaded yet'}</span>
              </span>
              {d.uploadedOn ? (
                <Button size="sm" variant="outline" onClick={() => setPreview(d)}>
                  View
                </Button>
              ) : (
                <>
                  <StatusPill variant="warn" size="sm">
                    Missing
                  </StatusPill>
                  {canUpload && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        target.current = d.name
                        inputRef.current?.click()
                      }}
                    >
                      <Upload />
                      Upload
                    </Button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      </SectionCard>

      {canUpload && (
        <label
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => (target.current = null)}
          className={cn(
            'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed px-6 py-8 text-center transition-colors focus-within:ring-2 focus-within:ring-role',
            dragging ? 'border-role bg-role-tint' : 'border-line bg-paper hover:bg-paper2',
          )}
          aria-label="Upload documents"
        >
          <Upload className="size-6 text-ink3" aria-hidden />
          <span className="text-sm font-semibold text-ink">Drop files here, or choose files</span>
          <span className="text-xs text-ink3">PDF, JPG or PNG. Name the file after the document (e.g. “transfer-certificate.pdf”) and we'll file it.</span>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".pdf,.jpg,.jpeg,.png"
            className="sr-only"
            onChange={(e) => {
              void upload([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
        </label>
      )}

      <AttachmentPreview
        open={preview !== null}
        onOpenChange={(o) => !o && setPreview(null)}
        fileName={preview?.fileName ?? ''}
        title={preview ? `${preview.name} · ${fullName(student)}` : ''}
        subtitle={preview?.uploadedOn ? `Uploaded on ${day(preview.uploadedOn)}` : undefined}
        onDownload={download}
      />
    </div>
  )
}

// ── Remarks & incidents ───────────────────────────────────────────────────────
/** Teachers' remarks (shared with the teacher portal) and the office's notes and incidents, in one timeline. */
export function RemarksTab({ student }: { student: Student }) {
  useLiveData()
  const entries = getStudentTimeline(student.id)
  const [adding, setAdding] = useState(false)
  const incidents = entries.filter((r) => r.kind === 'incident').length

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink2">
          {entries.length - incidents} {entries.length - incidents === 1 ? 'remark' : 'remarks'} · {incidents} {incidents === 1 ? 'incident' : 'incidents'}
        </p>
        <Button onClick={() => setAdding(true)}>
          <Plus />
          Add
        </Button>
      </div>
      {entries.length ? (
        <ol className="relative ml-3 flex flex-col gap-4 border-l border-line pl-6" aria-label="Remarks and incidents">
          {entries.map((r) => (
            <li key={r.id} className="relative rounded-card border border-line bg-paper px-5 py-4">
              <span aria-hidden className={cn('absolute top-5 -left-[31px] size-2.5 rounded-full ring-4 ring-paper2', r.kind === 'incident' ? 'bg-bad' : 'bg-stu')} />
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-ink">{day(r.date)}</span>
                <span className="text-xs font-bold tracking-wide text-ink3 uppercase">{r.kind}</span>
                <StatusPill variant={categoryVariant(r.category)} size="sm">
                  {r.category}
                </StatusPill>
                {r.sharedWithParent && <span className="text-xs text-ink3">Shared with parents</span>}
              </div>
              <p className="mt-1.5 text-sm text-ink">{r.text}</p>
              <p className="mt-1 text-xs text-ink3">Recorded by {r.by}</p>
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState module="stu" title="No remarks yet" description="Add a remark or record an incident. It shows here for the whole school team." action={{ label: 'Add remark', onClick: () => setAdding(true), icon: Plus }} />
      )}
      <AddEntryPanel open={adding} onOpenChange={setAdding} student={student} />
    </div>
  )
}

type TeacherCategory = (typeof TEACHER_REMARK_CATEGORIES)[number]['value']

function AddEntryPanel({ open, onOpenChange, student }: { open: boolean; onOpenChange: (open: boolean) => void; student: Student }) {
  // Remarks go to the teachers' remarks (staff track) so class teachers see them; incidents stay on the school file.
  const addRemark = useDataStore((s) => s.addStudentRemark)
  // Incidents are office notes, with their own permission (admin, principal, counsellor).
  const canRecordIncident = useCan('students.notes.edit')
  const { addStudentNote: addNote } = usePeopleActions()
  const [saving, setSaving] = useState(false)
  const userId = useSession((s) => s.currentUser?.id ?? '')
  const by = useStaffName()
  const [kind, setKind] = useState<'remark' | 'incident'>('remark')
  const [category, setCategory] = useState<string>('positive')
  const [shared, setShared] = useState(false)
  const [date, setDate] = useState(TODAY_ISO)
  const [text, setText] = useState('')
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    if (!open) return
    setKind('remark')
    setCategory('positive')
    setShared(false)
    setDate(TODAY_ISO)
    setText('')
    setSubmitted(false)
  }, [open])

  const categories =
    kind === 'remark' ? TEACHER_REMARK_CATEGORIES.map((c) => ({ value: c.value as string, label: c.label as string })) : INCIDENT_CATEGORIES.map((c) => ({ value: c as string, label: c as string }))
  const label = categories.find((c) => c.value === category)?.label ?? category
  const error = text.trim() ? '' : kind === 'incident' ? 'Describe what happened and what was done.' : 'Write the remark.'

  async function save() {
    setSubmitted(true)
    if (error || saving) return
    if (kind === 'remark') addRemark({ studentId: student.id, category: category as TeacherCategory, text: text.trim(), by: userId, sharedWithParent: shared })
    else {
      setSaving(true)
      try {
        await addNote({ studentId: student.id, date, kind: 'incident', category: category as NoteCategory, text: text.trim(), by })
      } catch (e) {
        toast.error('Incident not recorded', { description: actionErrorMessage(e) })
        return
      } finally {
        setSaving(false)
      }
    }
    onOpenChange(false)
    toast.success(kind === 'incident' ? 'Incident recorded' : 'Remark added', { description: `${fullName(student)} · ${label}` })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={kind === 'incident' ? 'Record an incident' : 'Add a remark'}
      description={fullName(student)}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            {kind === 'incident' ? 'Record incident' : 'Add remark'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div role="radiogroup" aria-label="Type" className="grid grid-cols-2 gap-2">
          {(canRecordIncident ? (['remark', 'incident'] as const) : (['remark'] as const)).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => {
                setKind(k)
                setCategory(k === 'incident' ? 'Discipline' : 'positive')
              }}
              className={cn('h-control cursor-pointer rounded-control border text-sm font-semibold capitalize', kind === k ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2')}
            >
              {k}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category" htmlFor="rmk-cat">
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger id="rmk-cat" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {categories.map((c) => (
                  <SelectItem key={c.value} value={c.value}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {kind === 'incident' && (
            <Field label="Date" htmlFor="rmk-date">
              <Input id="rmk-date" type="date" max={TODAY_ISO} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </Field>
          )}
        </div>
        <Field label={kind === 'incident' ? 'What happened' : 'Remark'} htmlFor="rmk-text" error={submitted ? error : ''}>
          <Textarea id="rmk-text" rows={5} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={Boolean(submitted && error)} />
        </Field>
        {kind === 'remark' ? (
          <Label className="flex cursor-pointer items-center gap-3 font-normal text-ink">
            <Switch checked={shared} onCheckedChange={setShared} />
            Share with parents in their app
          </Label>
        ) : null}
        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
          {kind === 'remark' ? `Recorded as ${by}. Class teachers see remarks on their Students page.` : `Recorded as ${by}. Parents don't see incidents.`}
        </p>
      </div>
    </SidePanel>
  )
}

// ── Certificates ──────────────────────────────────────────────────────────────
const CERTIFICATE_ORDER: CertificateType[] = ['bonafide', 'study', 'conduct', 'transfer']

export function CertificatesTab({ student }: { student: Student }) {
  useLiveData()
  const navigate = useNavigate()
  const [open, setOpen] = useState<CertificateType | null>(null)
  const issued = getIssuedCertificates(student.id)

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {CERTIFICATE_ORDER.map((t) => (
          <button key={t} type="button" onClick={() => setOpen(t)} className="flex cursor-pointer flex-col items-start gap-2 rounded-card border border-line bg-paper p-4 text-left hover:bg-paper2">
            <span className="flex size-9 items-center justify-center rounded-control bg-stu-tint text-stu">
              <Award className="size-5" aria-hidden />
            </span>
            <span className="text-sm font-bold text-ink">{CERTIFICATE_TYPES[t].label}</span>
            <span className="text-xs text-ink3 tabular-nums">Next {nextCertificateSerial(t)}</span>
          </button>
        ))}
      </div>

      <SectionCard title="Issued" aside={issued.length ? String(issued.length) : undefined}>
        {issued.length ? (
          <ul className="divide-y divide-line">
            {issued.map((c) => (
              <li key={c.id} className="flex items-center gap-4 px-5 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-ink">{CERTIFICATE_TYPES[c.type].label}</span>
                  <span className="block text-xs text-ink3 tabular-nums">
                    {c.serial} · {day(c.issuedOn)} · by {c.by}
                  </span>
                </span>
                <Button size="sm" variant="outline" onClick={() => toast.success('Certificate downloaded', { description: `${c.id}.pdf` })}>
                  <Download />
                  Download
                </Button>
                <Button size="sm" variant="outline" onClick={() => navigate(`/print/certificate/${c.id}`)}>
                  <Printer />
                  Print
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            compact
            module="stu"
            title="No certificates issued yet"
            description="Choose a certificate above to preview it. Printing or downloading issues it with the next serial number."
            action={{ label: `Issue ${CERTIFICATE_TYPES.bonafide.label.toLowerCase()}`, onClick: () => setOpen('bonafide') }}
          />
        )}
      </SectionCard>

      <CertificatePreviewDialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)} student={student} type={open ?? 'bonafide'} />
    </div>
  )
}
