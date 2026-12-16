// Which modules a school has (Prompt 7; PRD PLAT-9). The keys are the permission table's modules (the app's design
// system keys). v1.1 modules (operations = transport, library and gate, and Ask AI) stay in demo mode: on in the demo
// school (schools.is_demo, Aarambh), off for every real school, and can't be switched on there.
// Admissions (Phase 4, admissions field visits) left the v1.1 list: a real school may switch it on, and it starts off
// (DEFAULT_OFF_MODULES). The demo school keeps it on, on its mock data.
// A school's own choices live in schools.settings.modules ({ fin: false, ... }: absent means on, except for a
// default-off module in a real school, where absent means off).
import { PERMISSION_MODULES, type PermissionModule } from './permissions'

export type ModuleKey = PermissionModule
export const MODULE_KEYS = PERMISSION_MODULES

export const V1_1_MODULES = ['ops', 'ai'] as const satisfies readonly ModuleKey[]

/** Modules a real school has only once its admin switches them on (Settings → Modules). The demo school: on. */
export const DEFAULT_OFF_MODULES = ['adm', 'hos'] as const satisfies readonly ModuleKey[]

const isV11 = (key: ModuleKey) => (V1_1_MODULES as readonly string[]).includes(key)
const isDefaultOff = (key: ModuleKey) => (DEFAULT_OFF_MODULES as readonly string[]).includes(key)

/** Whether a school may switch the module on at all. */
export function moduleAvailable(key: ModuleKey, isDemo: boolean): boolean {
  return isDemo || !isV11(key)
}

export type ModuleSwitches = Partial<Record<ModuleKey, boolean>>

/** Whether one module is on: the school's choice, its default when it made none, never a v1.1 module outside the demo. */
export function moduleOn(key: ModuleKey, saved: ModuleSwitches, isDemo: boolean): boolean {
  if (!moduleAvailable(key, isDemo)) return false
  return !isDemo && isDefaultOff(key) ? saved[key] === true : saved[key] !== false
}

/** What is on: the school's choices, with v1.1 modules forced off outside the demo school. */
export function effectiveModules(saved: ModuleSwitches, isDemo: boolean): Record<ModuleKey, boolean> {
  return Object.fromEntries(MODULE_KEYS.map((k) => [k, moduleOn(k, saved, isDemo)])) as Record<ModuleKey, boolean>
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
