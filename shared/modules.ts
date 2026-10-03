// Which modules a school has (Prompt 7; PRD PLAT-9). The keys are the permission table's modules (the app's design
// system keys). v1.1 modules (admissions, operations = transport, library and gate, and Ask AI) stay in demo mode: on
// in the demo school (schools.is_demo, Aarambh), off for every real school, and can't be switched on there.
// A school's own choices live in schools.settings.modules ({ fin: false, ... }: absent means on).
import { PERMISSION_MODULES, type PermissionModule } from './permissions'

export type ModuleKey = PermissionModule
export const MODULE_KEYS = PERMISSION_MODULES

export const V1_1_MODULES = ['adm', 'ops', 'ai'] as const satisfies readonly ModuleKey[]

const isV11 = (key: ModuleKey) => (V1_1_MODULES as readonly string[]).includes(key)

/** Whether a school may switch the module on at all. */
export function moduleAvailable(key: ModuleKey, isDemo: boolean): boolean {
  return isDemo || !isV11(key)
}

export type ModuleSwitches = Partial<Record<ModuleKey, boolean>>

/** What is on: the school's choices, with v1.1 modules forced off outside the demo school. */
export function effectiveModules(saved: ModuleSwitches, isDemo: boolean): Record<ModuleKey, boolean> {
  return Object.fromEntries(MODULE_KEYS.map((k) => [k, moduleAvailable(k, isDemo) && saved[k] !== false])) as Record<
    ModuleKey,
    boolean
  >
}

/** The modules a change would switch on although the school may not have them. */
export function refusedModules(changes: ModuleSwitches, isDemo: boolean): ModuleKey[] {
  return MODULE_KEYS.filter((k) => changes[k] === true && !moduleAvailable(k, isDemo))
}

/** A school's saved switches from schools.settings.modules (the school's own JSON): only booleans for known modules. */
export function parseModuleSwitches(value: unknown): ModuleSwitches {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: ModuleSwitches = {}
  for (const key of MODULE_KEYS) {
    const v = (value as Record<string, unknown>)[key]
    if (typeof v === 'boolean') out[key] = v
  }
  return out
}
