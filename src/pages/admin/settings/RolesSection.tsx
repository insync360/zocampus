import { cn } from '@/lib/utils'
import { MODULE_KEYS, MODULES } from '@/lib/design'
import { FIELD_PERMISSION_LABEL, PERMISSION_LEVELS, PERMISSION_ROLES, type FieldPermissions, type PermissionLevel, type PermissionRole } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { toast } from '@/components/app'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Panel, SectionHeading } from './shared'

const LEVEL_LABEL: Record<PermissionLevel, string> = { view: 'View', edit: 'Edit', approve: 'Approve' }

const FIELD_HELP: Record<keyof FieldPermissions, string> = {
  teachersSeeFeeStatus: "Shows paid, due or overdue on a student's profile in the teacher portal. Off: teachers see “Fee details are visible to the office”.",
  hmSeesSalaries: 'Admin / HM sees salary figures in HR and payroll.',
}

/** The permission matrix (roles × modules, View / Edit / Approve) plus field-level flags. This is the app's one permission table. */
export function RolesSection() {
  const permissions = useDataStore((s) => s.permissions)
  const fields = useDataStore((s) => s.fieldPermissions)
  const setPermission = useDataStore((s) => s.setPermission)
  const setFieldPermission = useDataStore((s) => s.setFieldPermission)
  const active = useSession((s) => s.activeModules)

  function change(role: PermissionRole, roleLabel: string, module: (typeof MODULE_KEYS)[number], level: PermissionLevel, on: boolean) {
    setPermission(role, module, level, on)
    toast.success('Permission updated', {
      id: 'permission',
      description: `${roleLabel} ${on ? 'can now' : 'can no longer'} ${LEVEL_LABEL[level].toLowerCase()} ${MODULES[module].name}${on && level !== 'view' ? ' (View added too)' : ''}`,
    })
  }

  return (
    <>
      <SectionHeading
        title="Roles & permissions"
        description="V view · E edit · A approve. Ticking Edit or Approve also gives View; clearing View removes all three. Switched-off modules stay hidden whatever this says."
      />
      <div className="overflow-x-auto rounded-card border border-line bg-paper">
        <table className="w-full border-collapse text-sm" aria-label="Permissions by role and module">
          <thead>
            <tr className="border-b border-line bg-paper2">
              <th rowSpan={2} scope="col" className="px-4 py-2 text-left text-xs font-bold text-ink2">
                Module
              </th>
              {PERMISSION_ROLES.map((r) => (
                <th key={r.id} colSpan={3} scope="colgroup" className="border-l border-line px-2 pt-2 pb-1 text-center text-xs font-bold whitespace-nowrap text-ink">
                  {r.label}
                </th>
              ))}
            </tr>
            <tr className="border-b border-line bg-paper2">
              {PERMISSION_ROLES.flatMap((r) =>
                PERMISSION_LEVELS.map((l, i) => (
                  <th key={`${r.id}-${l}`} scope="col" className={cn('px-1 pb-1.5 text-center text-[11px] font-semibold text-ink3', i === 0 && 'border-l border-line')}>
                    <abbr title={LEVEL_LABEL[l]} className="no-underline">
                      {LEVEL_LABEL[l][0]}
                    </abbr>
                  </th>
                )),
              )}
            </tr>
          </thead>
          <tbody>
            {MODULE_KEYS.map((k) => (
              <tr key={k} className="border-b border-line last:border-0 hover:bg-paper2/60">
                <th scope="row" className="px-4 py-2 text-left font-semibold whitespace-nowrap text-ink">
                  <span className="flex items-center gap-2">
                    <span aria-hidden className={cn('size-2.5 rounded-sm', MODULES[k].bg)} />
                    {MODULES[k].name}
                    {active[k] === false && <span className="text-xs font-normal text-ink3">(off)</span>}
                  </span>
                </th>
                {PERMISSION_ROLES.flatMap((r) =>
                  PERMISSION_LEVELS.map((l, i) => {
                    const granted = (permissions[r.id][k] ?? []).includes(l)
                    return (
                      <td key={`${r.id}-${l}`} className={cn('px-1 py-2 text-center', i === 0 && 'border-l border-line')}>
                        <Checkbox
                          checked={granted}
                          onCheckedChange={(c) => change(r.id, r.label, k, l, c === true)}
                          aria-label={`${r.label}: ${LEVEL_LABEL[l]} ${MODULES[k].name}`}
                          data-perm={`${r.id}:${k}:${l}`}
                        />
                      </td>
                    )
                  }),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Panel title="Field-level permissions" description="Exceptions to the table above, for sensitive fields." className="mt-4">
        <ul className="flex flex-col divide-y divide-line">
          {(Object.keys(FIELD_PERMISSION_LABEL) as (keyof FieldPermissions)[]).map((key) => (
            <li key={key} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
              <div>
                <p className="text-sm font-semibold text-ink">{FIELD_PERMISSION_LABEL[key]}</p>
                <p className="text-xs text-ink2">{FIELD_HELP[key]}</p>
              </div>
              <Switch
                checked={fields[key]}
                aria-label={FIELD_PERMISSION_LABEL[key]}
                data-field={key}
                onCheckedChange={(on) => {
                  setFieldPermission(key, on)
                  toast.success(on ? 'Turned on' : 'Turned off', { description: FIELD_PERMISSION_LABEL[key] })
                }}
              />
            </li>
          ))}
        </ul>
      </Panel>
    </>
  )
}
