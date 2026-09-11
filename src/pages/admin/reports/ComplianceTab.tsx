import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CircleAlert, CircleCheck, FileCog, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import { COMPLIANCE_DUE, getComplianceChecks, school, SCHOOL_CODES, TODAY_ISO, type ComplianceCheck, type ComplianceReportId } from '@/mock'
import { useDataStore } from '@/store'
import { Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { OPEN_MONTH } from '../hr/meta'

/** "2026-09" → "sep-2026"; "2026-09-10" → "10-sep-2026" (for file names). */
const monthSlug = (ym: string) => `${formatMonthYear(ym).slice(0, 3).toLowerCase()}-${ym.slice(0, 4)}`
const daySlug = (iso: string) => `${Number(iso.slice(8, 10))}-${monthSlug(iso.slice(0, 7))}`
const YEAR = school.academicYear

const FILINGS: { id: ComplianceReportId; title: string; description: string; file: string }[] = [
  { id: 'udise', title: 'UDISE+ export', description: `School, enrolment and teacher data for the national portal (UDISE ${SCHOOL_CODES.udise}).`, file: `udise-plus-${YEAR}.xlsx` },
  { id: 'cbse-loc', title: 'Board registration list', description: `Class 10 candidates in the CBSE LOC format (affiliation ${SCHOOL_CODES.cbseAffiliation}).`, file: 'cbse-loc-class-10.xlsx' },
  { id: 'rte', title: 'RTE quota and reimbursement claim', description: 'RTE seats filled in Classes 1–8 and the state reimbursement claim.', file: `rte-claim-${YEAR}.pdf` },
  { id: 'payroll-filings', title: 'Statutory payroll filings', description: 'EPF ECR, ESI, Professional Tax and TDS for the payroll month.', file: `statutory-filings-${monthSlug(OPEN_MONTH)}.zip` },
  { id: 'fee-return', title: 'State fee-regulation return', description: 'Fee structure, increase, concessions and collections for the state return.', file: `fee-regulation-return-${YEAR}.pdf` },
  { id: 'inspection', title: 'Inspection pack', description: 'Attendance, fee, staff, admissions and exam registers bundled as one PDF.', file: `inspection-pack-${daySlug(TODAY_ISO)}.pdf` },
]

const STATUS: Record<ComplianceCheck['status'], { variant: StatusKey; label: string; icon: typeof CircleCheck; color: string }> = {
  complete: { variant: 'good', label: 'Complete', icon: CircleCheck, color: 'text-good' },
  attention: { variant: 'warn', label: 'Check', icon: TriangleAlert, color: 'text-warn' },
  missing: { variant: 'bad', label: 'Missing', icon: CircleAlert, color: 'text-bad' },
}

/** Compliance filings: each card opens its readiness checks (complete, check, missing, with links to fix) and "Generate". */
export function ComplianceTab() {
  const generated = useDataStore((s) => s.complianceGenerated)
  const [openId, setOpenId] = useState<ComplianceReportId | null>(null)

  return (
    <>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
        {FILINGS.map((f) => {
          const checks = getComplianceChecks(f.id)
          const ready = checks.filter((c) => c.status === 'complete').length
          const missing = checks.filter((c) => c.status === 'missing').length
          const due = COMPLIANCE_DUE[f.id]
          return (
            <li key={f.id} data-filing={f.id} className="flex flex-col rounded-card border border-line bg-paper p-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-bold text-ink">{f.title}</h3>
                {missing ? (
                  <StatusPill variant="bad" size="sm">
                    {missing} missing
                  </StatusPill>
                ) : ready === checks.length ? (
                  <StatusPill variant="good" size="sm">
                    Ready
                  </StatusPill>
                ) : (
                  <StatusPill variant="warn" size="sm">
                    To check
                  </StatusPill>
                )}
              </div>
              <p className="mt-1 flex-1 text-xs text-ink2">{f.description}</p>
              <p className="mt-3 text-xs text-ink3">
                {ready} of {checks.length} checks complete{due ? ` · due ${formatDate(parseISODate(due), { year: true })}` : ' · prepared on request'}
                {generated[f.id] ? ` · generated ${generated[f.id] === TODAY_ISO ? 'today' : formatDate(parseISODate(generated[f.id]!))}` : ''}
              </p>
              <Button variant="outline" size="sm" className="mt-3 self-start" onClick={() => setOpenId(f.id)}>
                <FileCog />
                Check and generate
              </Button>
            </li>
          )
        })}
      </ul>
      <FilingDialog filing={FILINGS.find((f) => f.id === openId)} onClose={() => setOpenId(null)} />
    </>
  )
}

function FilingDialog({ filing, onClose }: { filing?: (typeof FILINGS)[number]; onClose: () => void }) {
  const navigate = useNavigate()
  const markGenerated = useDataStore((s) => s.markComplianceGenerated)
  const [progress, setProgress] = useState<number | null>(null)
  const checks = filing ? getComplianceChecks(filing.id) : []
  const gaps = checks.filter((c) => c.status !== 'complete').length

  useEffect(() => setProgress(null), [filing?.id])
  // "Generate": a short progress bar, then the file is ready.
  useEffect(() => {
    if (progress == null || progress >= 100) return
    const timer = setTimeout(() => setProgress((p) => Math.min(100, (p ?? 0) + 25)), 300)
    return () => clearTimeout(timer)
  }, [progress])
  useEffect(() => {
    if (progress !== 100 || !filing) return
    markGenerated(filing.id)
    toast.success('File generated', { description: `${filing.file}${gaps ? ` · ${gaps} ${gaps === 1 ? 'item' : 'items'} still to fix` : ''}` })
    setProgress(null)
  }, [progress, filing, gaps, markGenerated])

  return (
    <Dialog
      open={Boolean(filing)}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={filing?.title ?? ''}
      description={gaps ? `${gaps} of ${checks.length} checks ${gaps === 1 ? 'needs' : 'need'} attention before filing.` : 'Every check is complete.'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={() => setProgress(0)} disabled={progress != null}>
            <FileCog />
            {progress != null ? 'Generating…' : 'Generate'}
          </Button>
        </>
      }
    >
      <ul className="flex flex-col divide-y divide-line" aria-label="Checks">
        {checks.map((c) => {
          const s = STATUS[c.status]
          return (
            <li key={c.id} data-check={c.id} className="flex items-start gap-3 py-3">
              <s.icon className={cn('mt-0.5 size-5 shrink-0', s.color)} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink">
                  {c.label} <span className="sr-only">({s.label})</span>
                </p>
                <p className="text-sm text-ink2">{c.detail}</p>
              </div>
              {c.fix && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onClose()
                    navigate(c.fix!.to)
                  }}
                >
                  {c.fix.label}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {progress != null && (
        <div className="mt-3" role="status" aria-live="polite">
          <p className="text-sm font-semibold text-ink">Generating {filing?.file}… {progress}%</p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset">
            <div className="h-full rounded-full bg-role transition-[width]" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}
    </Dialog>
  )
}
