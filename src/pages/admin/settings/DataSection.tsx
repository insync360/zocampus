import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { DatabaseBackup, LoaderCircle, ShieldCheck } from 'lucide-react'
import { formatDateTime } from '@/lib/format'
import { BACKUPS, NOW_TIME, TODAY_ISO } from '@/mock'
import { useDataStore } from '@/store'
import { StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Panel, SectionHeading } from './shared'

/** Backups. Exports, consent and retention moved to Privacy (Prompt 35), where they are real. */
export function DataSection() {
  const logAudit = useDataStore((s) => s.logAudit)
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
      <SectionHeading title="Data" description="Your school's data belongs to the school. Check backups here; export it and set how long records are kept in Privacy." />
      <div className="grid grid-cols-2 items-start gap-4">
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
          <Button asChild variant="outline">
            <Link to="/admin/settings?section=privacy">
              <ShieldCheck />
              Open Privacy
            </Link>
          </Button>
        </Panel>
      </div>
    </>
  )
}
