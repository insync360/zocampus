import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, DatabaseBackup, LoaderCircle, ShieldCheck } from 'lucide-react'
import { formatDateTime } from '@/lib/format'
import { BACKUPS, NOW_TIME, TODAY_ISO } from '@/mock'
import { useDataStore } from '@/store'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Panel, SectionHeading } from './shared'

/** Backups and the year rollover. Exports, consent and retention moved to Privacy (Prompt 35), where they are real. */
export function DataSection() {
  const logAudit = useDataStore((s) => s.logAudit)
  const navigate = useNavigate()
  // Prompt 34: the way in to the year rollover, for a role that may see it (a dev-switcher session always shows the
  // card: the page behind it explains that the rollover runs on a signed-in school).
  const fromApi = useDataSource() === 'api'
  const canSeeRollover = useCan('rollover.view')
  const [backingUp, setBackingUp] = useState(false)
  const [lastBackup, setLastBackup] = useState(BACKUPS.lastAt)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])
  function backUpNow() {
    setBackingUp(true)
    timer.current = window.setTimeout(() => {
      setBackingUp(false)
      setLastBackup(`${TODAY_ISO}T${NOW_TIME}`)
      logAudit({ area: 'Data', action: 'Backup taken', entity: 'All data', after: BACKUPS.size })
      toast.success('Backup complete', { description: `${BACKUPS.size} · stored in ${BACKUPS.region}` })
    }, 1500)
  }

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

        <Panel title="Exports, consent and retention" description="Data exports, parents' consent, privacy requests and how long records are kept are in Privacy.">
          <Button variant="outline" onClick={() => navigate('/admin/settings?section=privacy')}>
            <ShieldCheck />
            Open Privacy
          </Button>
        </Panel>
      </div>
    </>
  )
}
