import { useCallback, useEffect, useRef, useState } from 'react'
import { FIELD_FLAGS, withLevel, type PermissionSettings } from '@shared/permissions'
import { cn } from '@/lib/utils'
import { MODULE_KEYS, MODULES, type ModuleKey } from '@/lib/design'
import { ApiError } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import { settingsApi } from '@/lib/settingsApi'
import { FIELD_PERMISSION_LABEL, PERMISSION_LEVELS, PERMISSION_ROLES, type FieldPermissions, type PermissionLevel, type PermissionMatrix, type PermissionRole } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { EmptyState, Skeleton, toast } from '@/components/app'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Panel, SectionHeading } from './shared'

const LEVEL_LABEL: Record<PermissionLevel, string> = { view: 'View', edit: 'Edit', approve: 'Approve' }

const FIELD_HELP: Record<keyof FieldPermissions, string> = {
  teachersSeeFeeStatus: "Shows paid, due or overdue on a student's profile in the teacher portal. Off: teachers see “Fee details are visible to the office”.",
  hmSeesSalaries: 'Admin / HM sees salary figures in HR and payroll.',
}

/** The Settings switches as the server's field rows say them (each switch is one or more field × role rows). */
function flagsOf(settings: PermissionSettings): FieldPermissions {
  return Object.fromEntries(
    (Object.keys(FIELD_FLAGS) as (keyof typeof FIELD_FLAGS)[]).map((key) => {
      const { field, roles } = FIELD_FLAGS[key]
      return [key, roles.every((r) => settings.fields[field][r])]
    }),
  ) as unknown as FieldPermissions
}

type Table =
  | { status: 'loading' }
  | { status: 'error'; message: string; retry: () => void }
  | {
      status: 'ready'
      /** A save is on its way: controls wait, so saves run one at a time. */
      busy: boolean
      matrix: PermissionMatrix
      flags: FieldPermissions
      /** Resolves true when saved. */
      setLevel: (role: PermissionRole, module: ModuleKey, level: PermissionLevel, on: boolean) => Promise<boolean>
      setFlag: (key: keyof FieldPermissions, on: boolean) => Promise<boolean>
    }

/**
 * Signed in: the school's table from the API (saved there, audited there). Dev switcher: the mock store, as before.
 */
function usePermissionTable(): Table {
  const server = useSession((s) => s.source === 'server')
  const storeMatrix = useDataStore((s) => s.permissions)
  const storeFlags = useDataStore((s) => s.fieldPermissions)
  const setPermission = useDataStore((s) => s.setPermission)
  const setFieldPermission = useDataStore((s) => s.setFieldPermission)
  const [remote, setRemoteState] = useState<PermissionSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The newest table, so quick clicks each build on the one before (not on the render they came from).
  const latest = useRef<PermissionSettings | null>(null)
  const setRemote = useCallback((next: PermissionSettings | null) => {
    latest.current = next
    setRemoteState(next)
  }, [])

  const load = useCallback(() => {
    setError(null)
    settingsApi
      .permissions()
      .then(setRemote)
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load the permission table.'))
  }, [setRemote])
  useEffect(() => {
    if (server) load()
  }, [server, load])

  if (!server) {
    return {
      status: 'ready',
      busy: false,
      matrix: storeMatrix,
      flags: storeFlags,
      setLevel: async (role, module, level, on) => {
        setPermission(role, module, level, on)
        return true
      },
      setFlag: async (key, on) => {
        setFieldPermission(key, on)
        return true
      },
    }
  }
  if (error) return { status: 'error', message: error, retry: load }
  if (!remote) return { status: 'loading' }

  async function save(changes: Parameters<typeof settingsApi.savePermissions>[0], optimistic: PermissionSettings) {
    setRemote(optimistic)
    setBusy(true)
    try {
      const saved = await settingsApi.savePermissions(changes)
      // A later save may already be on screen; its own answer will bring the server's table.
      if (latest.current === optimistic) setRemote(saved)
      return true
    } catch (e) {
      // Show what the server has, not a guess (controls stay disabled until it arrives).
      await settingsApi
        .permissions()
        .then(setRemote)
        .catch(() => load())
      toast.error('Could not save the change', { description: e instanceof ApiError ? e.message : 'Check the connection and try again.' })
      return false
    } finally {
      setBusy(false)
    }
  }

  return {
    status: 'ready',
    busy,
    matrix: remote.matrix as PermissionMatrix,
    flags: flagsOf(remote),
    setLevel: async (role, module, level, on) => {
      const base = latest.current ?? remote
      const current = base.matrix[role][module] ?? []
      const next = withLevel(current, level, on)
      if (next.join() === current.join()) return true
      const optimistic = structuredClone(base)
      optimistic.matrix[role][module] = next
      return save({ matrix: { [role]: { [module]: next } } }, optimistic)
    },
    setFlag: async (key, on) => {
      const { field, roles } = FIELD_FLAGS[key]
      const optimistic = structuredClone(latest.current ?? remote)
      for (const r of roles) optimistic.fields[field][r] = on
      return save({ fields: { [field]: Object.fromEntries(roles.map((r) => [r, on])) } }, optimistic)
    },
  }
}

/** The permission matrix (roles × modules, View / Edit / Approve) plus field-level flags. This is the app's one permission table. */
export function RolesSection() {
  const table = usePermissionTable()
  const canEdit = useCan('settings.permissions.edit')
  const active = useSession((s) => s.activeModules)

  const heading = (
    <SectionHeading
      title="Roles & permissions"
      description="V view · E edit · A approve. Ticking Edit or Approve also gives View; clearing View removes all three. Switched-off modules stay hidden whatever this says."
    />
  )
  if (table.status === 'loading') {
    return (
      <>
        {heading}
        <Skeleton className="h-96 w-full rounded-card" />
      </>
    )
  }
  if (table.status === 'error') {
    return (
      <>
        {heading}
        <EmptyState compact title="Couldn't load the permission table" description={table.message} action={{ label: 'Try again', onClick: table.retry }} />
      </>
    )
  }
  const { matrix: permissions, flags: fields } = table

  const { setLevel, setFlag, busy } = table
  const change = async (role: PermissionRole, roleLabel: string, module: ModuleKey, level: PermissionLevel, on: boolean) => {
    if (!(await setLevel(role, module, level, on))) return
    toast.success('Permission updated', {
      id: 'permission',
      description: `${roleLabel} ${on ? 'can now' : 'can no longer'} ${LEVEL_LABEL[level].toLowerCase()} ${MODULES[module].name}${on && level !== 'view' ? ' (View added too)' : ''}`,
    })
  }

  return (
    <>
      {heading}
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
                          disabled={!canEdit || busy}
                          onCheckedChange={(c) => void change(r.id, r.label, k, l, c === true)}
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
                disabled={!canEdit || busy}
                aria-label={FIELD_PERMISSION_LABEL[key]}
                data-field={key}
                onCheckedChange={async (on) => {
                  if (!(await setFlag(key, on))) return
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
