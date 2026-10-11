import type { ReactElement } from 'react'
import { Database, History, Languages, LayoutGrid, LifeBuoy, Plug, School, ShieldCheck, Users, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useDataStore, useLiveData } from '@/store'
import { PageHeader, useTabParam } from '@/components/app'
import { ProfileSection } from './ProfileSection'
import { ModulesSection } from './ModulesSection'
import { RolesSection } from './RolesSection'
import { UsersSection } from './UsersSection'
import { IntegrationsSection } from './IntegrationsSection'
import { TemplatesSection } from './TemplatesSection'
import { AuditSection } from './AuditSection'
import { DataSection } from './DataSection'
import { PrivacySection } from './privacy/PrivacySection'
import { SupportAccessSection } from './SupportAccessSection'
import type { SectionProps } from './shared'

const SECTIONS: { id: string; label: string; icon: LucideIcon; body: (props: SectionProps) => ReactElement }[] = [
  { id: 'profile', label: 'School profile', icon: School, body: ProfileSection },
  { id: 'modules', label: 'Modules', icon: LayoutGrid, body: ModulesSection },
  { id: 'roles', label: 'Roles & permissions', icon: ShieldCheck, body: RolesSection },
  { id: 'users', label: 'Users', icon: Users, body: UsersSection },
  { id: 'integrations', label: 'Integrations', icon: Plug, body: IntegrationsSection },
  { id: 'templates', label: 'Templates & languages', icon: Languages, body: TemplatesSection },
  { id: 'audit', label: 'Audit log', icon: History, body: AuditSection },
  // Prompt 33: who from School OS support may view the school, and when they did.
  { id: 'support', label: 'Support access', icon: LifeBuoy, body: SupportAccessSection },
  { id: 'data', label: 'Data', icon: Database, body: DataSection },
  // Prompt 35: consent, requests, the retention schedule, exports and the grievance officer, on real data.
  { id: 'privacy', label: 'Privacy', icon: ShieldCheck, body: PrivacySection },
]

/** /admin/settings: sub-navigation on the left, one section at a time (?section=). */
export default function AdminSettings() {
  useLiveData()
  const name = useDataStore((s) => s.schoolProfile.name)
  const [param, setSection] = useTabParam('profile', 'section')
  const current = SECTIONS.find((s) => s.id === param) ?? SECTIONS[0]
  const Body = current.body

  return (
    <>
      <PageHeader title="Settings" subtitle={`${name} · every change is recorded in the audit log`} />
      <div className="grid items-start gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="sticky top-0 flex flex-col gap-0.5 rounded-card border border-line bg-paper p-2">
          {SECTIONS.map((s) => {
            const active = s.id === current.id
            return (
              <button
                key={s.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setSection(s.id)}
                className={cn(
                  'flex h-10 cursor-pointer items-center gap-2.5 rounded-control px-3 text-left text-sm font-semibold whitespace-nowrap transition-colors',
                  active ? 'bg-role-tint text-role' : 'text-ink2 hover:bg-paper2 hover:text-ink',
                )}
              >
                <s.icon className="size-4 shrink-0" aria-hidden />
                {s.label}
              </button>
            )
          })}
        </nav>
        <div className="min-w-0" data-section={current.id}>
          <Body key={current.id} onNavigate={setSection} />
        </div>
      </div>
    </>
  )
}
