import { cn } from '@/lib/utils'
import { MODULE_KEYS, MODULES, type ModuleKey } from '@/lib/design'
import { NAV } from '@/components/shell/nav'
import { ROLE_PROFILES, useDataStore, useSession, type AppRole } from '@/store'
import { toast } from '@/components/app'
import { Switch } from '@/components/ui/switch'
import { SectionHeading } from './shared'

const DESCRIPTION: Record<ModuleKey, string> = {
  adm: 'Enquiries, applications, seats and the admission funnel.',
  stu: 'Student records, profiles, documents and certificates.',
  att: 'Daily and period registers, corrections and student leave.',
  aca: 'Timetable, syllabus, homework, exams and marks.',
  fin: 'Fee counter, dues, concessions, expenses and receipts.',
  hr: 'Staff records, leave, payroll and statutory filings.',
  com: 'Circulars, messages, PTMs and the parent inbox.',
  ops: 'Transport, library and the gate.',
  rep: 'The report library and compliance filings.',
  ai: 'Ask AI, for the principal.',
}

/** The menu items a module owns, per role, straight from the shell's menus. */
function menusFor(module: ModuleKey) {
  return (Object.keys(NAV) as AppRole[]).flatMap((role) => {
    const items = [...new Set(NAV[role].flatMap((g) => g.items).filter((i) => i.module === module).map((i) => i.label))]
    return items.length ? [`${ROLE_PROFILES[role].label}: ${items.join(', ')}`] : []
  })
}

/** Module cards with a switch each. Uses the session's activeModules, which the menus and route guard already read. */
export function ModulesSection() {
  const active = useSession((s) => s.activeModules)
  const setModuleActive = useSession((s) => s.setModuleActive)
  const logAudit = useDataStore((s) => s.logAudit)
  const count = MODULE_KEYS.filter((k) => active[k] !== false).length

  function toggle(k: ModuleKey, on: boolean) {
    const name = MODULES[k].name
    setModuleActive(k, on)
    logAudit({ area: 'Modules', action: on ? 'Module switched on' : 'Module switched off', entity: name, before: on ? 'Off' : 'On', after: on ? 'On' : 'Off' })
    toast.success(on ? `${name} switched on` : `${name} switched off`, {
      description: on ? 'Its menu items and pages are back for every role.' : 'Its menu items and pages are hidden for every role.',
    })
  }

  return (
    <>
      <SectionHeading
        title="Modules"
        description="Switch off what the school doesn't use. Its menu items and pages disappear for every role straight away."
        actions={
          <span className="rounded-full bg-paper px-3 py-1 text-sm font-semibold text-ink ring-1 ring-line" data-testid="active-count">
            Active: {count} of {MODULE_KEYS.length} modules
          </span>
        }
      />
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
        {MODULE_KEYS.map((k) => {
          const m = MODULES[k]
          const on = active[k] !== false
          const menus = menusFor(k)
          return (
            <li key={k} data-module={k} className={cn('flex flex-col rounded-card p-4 ring-1 transition-colors ring-inset', on ? cn(m.tint, m.ring) : 'bg-paper2 ring-line')}>
              <div className="flex items-start gap-3">
                <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-control', on ? m.bg : 'bg-ink3/40')} aria-hidden>
                  <m.icon className="size-5 text-white" />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className={cn('text-sm font-bold', on ? 'text-ink' : 'text-ink2')}>{m.name}</h3>
                  <p className="mt-0.5 text-xs text-ink2">{DESCRIPTION[k]}</p>
                </div>
                <Switch checked={on} onCheckedChange={(v) => toggle(k, v)} aria-label={`${m.name} module`} className="mt-1" />
              </div>
              <p className="mt-3 text-xs text-ink3">{menus.length ? `Menus · ${menus.join(' · ')}` : 'Not in any menu yet'}</p>
              <p className={cn('mt-auto pt-2 text-xs font-bold', on ? 'text-good' : 'text-ink3')}>{on ? 'On' : 'Off'}</p>
            </li>
          )
        })}
      </ul>
    </>
  )
}
