import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, DatabaseBackup, FileDown, LoaderCircle, Send } from 'lucide-react'
import { formatDateTime, formatNumber } from '@/lib/format'
import { BACKUPS, DPDP_CONSENT, NOW_TIME, RETENTION_LABEL, RETENTION_OPTIONS, TODAY_ISO, type RetentionSettings } from '@/mock'
import { useDataStore } from '@/store'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field, Panel, SectionHeading } from './shared'

const EXPORT_FILES = ['Students', 'Guardians', 'Staff', 'Attendance', 'Fees and receipts', 'Exams and marks', 'Payroll', 'Admissions', 'Transport and library']

/** Export everything, backups, DPDP consent and how long records are kept. */
export function DataSection() {
  const retention = useDataStore((s) => s.retention)
  const setRetention = useDataStore((s) => s.setRetention)
  const logAudit = useDataStore((s) => s.logAudit)
  const navigate = useNavigate()
  // Prompt 34: the way in to the year rollover, for a role that may see it (a dev-switcher session always shows the
  // card: the page behind it explains that the rollover runs on a signed-in school).
  const fromApi = useDataSource() === 'api'
  const canSeeRollover = useCan('rollover.view')
  const [progress, setProgress] = useState<number | null>(null)
  const [backingUp, setBackingUp] = useState(false)
  const [lastBackup, setLastBackup] = useState(BACKUPS.lastAt)
  const [draft, setDraft] = useState<RetentionSettings>(retention)
  const timer = useRef<number | undefined>(undefined)
  const pending = DPDP_CONSENT.total - DPDP_CONSENT.recorded

  useEffect(() => setDraft(retention), [retention])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  // Export: a short progress bar, then the bundle is ready.
  useEffect(() => {
    if (progress == null) return
    if (progress >= 100) {
      logAudit({ area: 'Data', action: 'Data exported', entity: 'All data', after: `${EXPORT_FILES.length} Excel files` })
      toast.success('Data exported', { description: `school-os-export-${TODAY_ISO}.zip · ${EXPORT_FILES.length} Excel files` })
      setProgress(null)
      return
    }
    const t = window.setTimeout(() => setProgress((p) => Math.min(100, (p ?? 0) + 20)), 300)
    return () => window.clearTimeout(t)
  }, [progress, logAudit])

  function backUpNow() {
    setBackingUp(true)
    timer.current = window.setTimeout(() => {
      setBackingUp(false)
      setLastBackup(`${TODAY_ISO}T${NOW_TIME}`)
      logAudit({ area: 'Data', action: 'Backup taken', entity: 'All data', after: BACKUPS.size })
      toast.success('Backup complete', { description: `${BACKUPS.size} · stored in ${BACKUPS.region}` })
    }, 1500)
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(retention)

  return (
    <>
      <SectionHeading title="Data" description="Your school's data belongs to the school. Export it, check backups and set how long records are kept." />
      <div className="grid grid-cols-2 items-start gap-4">
        {(!fromApi || canSeeRollover) && (
          <Panel
            title="Year rollover"
            description="Move the school to its next academic year: make the year ready, review every student's promotion and what is carried forward, then commit. The old year is archived and stays readable."
            className="col-span-2"
          >
            <Button variant="outline" onClick={() => navigate('/admin/rollover')}>
              Open year rollover
              <ArrowRight />
            </Button>
          </Panel>
        )}
        <Panel title="Export all data" description="One Excel file per area, bundled in a zip.">
          <p className="text-xs text-ink3">{EXPORT_FILES.join(' · ')}</p>
          {progress != null && (
            <div className="mt-3" role="status" aria-live="polite">
              <p className="text-sm font-semibold text-ink">Preparing export… {progress}%</p>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset">
                <div className="h-full rounded-full bg-role transition-[width]" style={{ width: `${progress}%` }} />
              </div>
            </div>
          )}
          <Button className="mt-4" variant="outline" disabled={progress != null} onClick={() => setProgress(0)}>
            <FileDown />
            Export all data
          </Button>
        </Panel>

        <Panel title="Backups">
          <div className="flex items-center gap-2">
            <StatusPill variant="good" size="sm">
              Backed up
            </StatusPill>
            <span className="text-sm text-ink2">Last backup {formatDateTime(lastBackup, TODAY_ISO)}</span>
          </div>
          <p className="mt-2 text-xs text-ink3">
            {BACKUPS.schedule} · {BACKUPS.size} · the last {BACKUPS.keptCopies} copies are kept · stored in {BACKUPS.region}
          </p>
          <Button className="mt-4" variant="outline" disabled={backingUp} onClick={backUpNow}>
            {backingUp ? <LoaderCircle className="animate-spin" /> : <DatabaseBackup />}
            {backingUp ? 'Backing up…' : 'Back up now'}
          </Button>
        </Panel>

        <Panel title="DPDP consent" description="Parents' consent to process their child's data, under the Digital Personal Data Protection Act.">
          <p className="text-3xl font-extrabold text-ink tabular-nums">
            {formatNumber(DPDP_CONSENT.recorded)} <span className="text-base font-semibold text-ink3">of {formatNumber(DPDP_CONSENT.total)} students</span>
          </p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
            <div className="h-full rounded-full bg-good" style={{ width: `${(DPDP_CONSENT.recorded / DPDP_CONSENT.total) * 100}%` }} />
          </div>
          <p className="mt-2 text-xs text-ink2">
            {pending} waiting for consent · {DPDP_CONSENT.withdrawn} withdrawn
          </p>
          <Button
            className="mt-4"
            variant="outline"
            onClick={() => {
              logAudit({ area: 'Data', action: 'Consent reminder sent', entity: 'Parents without consent', after: `${pending} students` })
              toast.success('Reminder sent', { description: `Parents of ${pending} students` })
            }}
          >
            <Send />
            Remind {pending} parents
          </Button>
        </Panel>

        <Panel title="Data retention" description="After this long, records are archived and then deleted.">
          <div className="grid grid-cols-2 gap-3">
            {(Object.keys(RETENTION_LABEL) as (keyof RetentionSettings)[]).map((k) => (
              <Field key={k} id={`ret-${k}`} label={RETENTION_LABEL[k]}>
                <Select value={draft[k]} onValueChange={(v) => setDraft({ ...draft, [k]: v })}>
                  <SelectTrigger id={`ret-${k}`} className="w-full bg-paper">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RETENTION_OPTIONS[k].map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ))}
          </div>
          <Button
            className="mt-4"
            disabled={!dirty}
            onClick={() => {
              setRetention(draft)
              toast.success('Retention settings saved')
            }}
          >
            Save retention
          </Button>
        </Panel>
      </div>
    </>
  )
}
