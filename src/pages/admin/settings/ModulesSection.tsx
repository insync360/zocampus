import { useState } from 'react'
import { Check } from 'lucide-react'
import { DEFAULT_MENU_ROLES, hasMenu, menuGrantable, MENU_ROLES, mergeMenus, viewGrantsFor } from '@shared/menus'
import type { SchoolRole } from '@shared/auth'
import type { PermissionMatrix } from '@shared/permissions'
import type { SchoolStatus } from '@shared/platform'
import { cn } from '@/lib/utils'
import { MODULE_KEYS, MODULES, type ModuleKey } from '@/lib/design'
import { api, ApiError } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import { applySchoolStatus, useSchoolStatus } from '@/lib/schoolStatus'
import { useDataStore, useSession } from '@/store'
import { toast } from '@/components/app'
import { Switch } from '@/components/ui/switch'
import { SectionHeading } from './shared'

const DESCRIPTION: Record<ModuleKey, string> = {
  adm: 'Enquiries, assigning them, and home visits recorded in the ZoCampus app.',
  stu: 'Student records, profiles, documents and certificates.',
  att: 'Daily and period registers, corrections and student leave.',
  aca: 'Timetable, syllabus, homework, exams and marks.',
  fin: 'Fee counter, dues, concessions and receipts.',
  hr: 'Staff records, leave, payroll and statutory filings.',
  com: 'Circulars, messages, PTMs and the parent inbox.',
  ops: 'Transport, library and the gate.',
  hos: 'Hostel layout, bed allotment, fees and the warden\'s night roll call.',
  rep: 'The report library and compliance filings.',
  ai: 'Ask AI, for the principal.',
}

const ROLE_LABEL: Record<SchoolRole, string> = {
  principal: 'Principal',
  admin: 'Admin',
  accountant: 'Accountant',
  front_office: 'Front office',
  counsellor: 'Counsellor',
  teacher: 'Teacher',
  staff: 'Non-teaching',
  parent: 'Parent',
  sales_executive: 'Sales executive',
  warden: 'Warden',
}

/**
 * Module cards with a switch each, and the roles that get the module's menus (shared/menus.ts).
 * Uses the session's activeModules, which the menus and route guard already read.
 * A real (server) session saves to the API (Prompt 7), which keeps v1.1 modules (operations, Ask AI) off outside the
 * demo school: their switch shows "Coming in v1.1". Admissions (Phase 4) is switchable for every school and starts off
 * for a real one. The dev switcher is the demo school, where all exist.
 */
export function ModulesSection() {
  const active = useSession((s) => s.activeModules)
  const source = useSession((s) => s.source)
  const setModuleActive = useSession((s) => s.setModuleActive)
  const logAudit = useDataStore((s) => s.logAudit)
  const status = useSchoolStatus()
  const menuRoles = useSession((s) => s.menuRoles)
  const setMenuRoles = useSession((s) => s.setMenuRoles)
  const permissions = useDataStore((s) => s.permissions)
  const setPermission = useDataStore((s) => s.setPermission)
  const canGive = useCan('settings.permissions.edit')
  const [saving, setSaving] = useState<ModuleKey | null>(null)
  const server = source === 'server'
  const available = (k: ModuleKey) => !server || (status?.available[k] ?? true)
  const isOn = (k: ModuleKey) => available(k) && active[k] !== false
  const count = MODULE_KEYS.filter(isOn).length

  function done(k: ModuleKey, on: boolean) {
    const name = MODULES[k].name
    toast.success(on ? `${name} switched on` : `${name} switched off`, {
      description: on ? 'Its menu items and pages are back for every role.' : 'Its menu items and pages are hidden for every role.',
    })
  }

  async function toggle(k: ModuleKey, on: boolean) {
    if (!server) {
      const name = MODULES[k].name
      setModuleActive(k, on)
      logAudit({ area: 'Modules', action: on ? 'Module switched on' : 'Module switched off', entity: name, before: on ? 'Off' : 'On', after: on ? 'On' : 'Off' })
      done(k, on)
      return
    }
    setSaving(k)
    try {
      applySchoolStatus(await api.put<SchoolStatus>('/v1/settings/modules', { modules: { [k]: on } }))
      done(k, on)
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null
      toast.error(
        code === 'module_unavailable'
          ? `${MODULES[k].name} is coming in v1.1`
          : code === 'school_suspended'
            ? "Not saved: the school's account is suspended"
            : 'Module not saved',
        { description: error instanceof ApiError ? error.message : undefined },
      )
    } finally {
      setSaving(null)
    }
  }

  async function give(k: ModuleKey, role: SchoolRole, on: boolean) {
    if (saving !== null) return
    const name = MODULES[k].name
    const changes = { [k]: { [role]: on } }
    const told = () =>
      toast.success(on ? `${name} given to ${ROLE_LABEL[role]}` : `${name} taken from ${ROLE_LABEL[role]}`, {
        id: 'module-menu',
        description: on
          ? DEFAULT_MENU_ROLES[k].includes(role)
            ? 'Its menus show for them again. What they may read or change is still set in Roles & permissions.'
            : 'Its menus show for them now, with View. Set Edit and Approve in Roles & permissions.'
          : 'Its menus are hidden for them. What they may read or change is still set in Roles & permissions.',
      })
    if (!server) {
      for (const g of viewGrantsFor(changes, menuRoles, permissions as PermissionMatrix)) setPermission(g.role, g.module, 'view', true)
      setMenuRoles(mergeMenus(menuRoles, changes))
      logAudit({ area: 'Modules', action: on ? 'Menus given' : 'Menus taken away', entity: `${name} · ${ROLE_LABEL[role]}`, before: on ? 'Hidden' : 'Shown', after: on ? 'Shown' : 'Hidden' })
      told()
      return
    }
    setSaving(k)
    try {
      applySchoolStatus(await api.put<SchoolStatus>('/v1/settings/menus', { menus: changes }))
      told()
    } catch (error) {
      toast.error('Menus not saved', { description: error instanceof ApiError ? error.message : 'Check the connection and try again.' })
    } finally {
      setSaving(null)
    }
  }

  return (
    <>
      <SectionHeading
        title="Modules"
        description="Switch off what the school doesn't use, and choose which roles get each module's menus. What a role may change is in Roles & permissions."
        actions={
          <span className="rounded-full bg-paper px-3 py-1 text-sm font-semibold text-ink ring-1 ring-line" data-testid="active-count">
            Active: {count} of {MODULE_KEYS.length} modules
          </span>
        }
      />
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
        {MODULE_KEYS.map((k) => {
          const m = MODULES[k]
          const on = isOn(k)
          const comingSoon = !available(k)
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
                <Switch
                  checked={on}
                  disabled={comingSoon || saving !== null || Boolean(status?.readOnly)}
                  onCheckedChange={(v) => void toggle(k, v)}
                  aria-label={`${m.name} module`}
                  className="mt-1"
                />
              </div>
              <fieldset className="mt-3" disabled={!on || !canGive || Boolean(status?.readOnly)} aria-busy={saving === k}>
                <legend className="text-xs font-semibold text-ink2">Menus for</legend>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {MENU_ROLES.map((role) => {
                    const possible = menuGrantable(k, role)
                    const given = hasMenu(k, role, menuRoles)
                    return (
                      <button
                        key={role}
                        type="button"
                        aria-pressed={given}
                        disabled={!possible}
                        aria-label={possible ? undefined : `${ROLE_LABEL[role]} (no ${m.name} pages for this role)`}
                        title={possible ? undefined : `${ROLE_LABEL[role]}: no ${m.name} pages for this role`}
                        onClick={() => void give(k, role, !given)}
                        data-menu={`${k}:${role}`}
                        className={cn(
                          'inline-flex min-h-7 items-center gap-1 rounded-full px-2.5 text-xs font-semibold ring-1 ring-inset',
                          given ? 'bg-paper text-ink ring-ink3/40' : 'bg-transparent text-ink3 ring-line',
                          possible ? 'cursor-pointer enabled:hover:ring-ink3 disabled:cursor-not-allowed disabled:opacity-60' : 'cursor-not-allowed opacity-50 ring-transparent',
                        )}
                      >
                        {given && <Check className="size-3" aria-hidden />}
                        {ROLE_LABEL[role]}
                      </button>
                    )
                  })}
                </div>
              </fieldset>
              <p className={cn('mt-auto pt-2 text-xs font-bold', on ? 'text-good' : 'text-ink3')}>
                {comingSoon ? 'Coming in v1.1' : on ? 'On' : 'Off'}
              </p>
            </li>
          )
        })}
      </ul>
    </>
  )
}
