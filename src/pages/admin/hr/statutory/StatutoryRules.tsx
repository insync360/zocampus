import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { addMonths, monthLabel } from '@shared/payroll'
import { PT_REGISTRATION, TAN, type ApiRuleVersion, type ApiStatutoryRules, type ApiStatutorySettings } from '@shared/statutory'
import { ruleInForce, ruleProblem, type EpfRule, type EsiRule, type PtRule, type StatutoryKind, type StatutoryRuleByKind } from '@shared/statutory-rules'
import { useCan } from '@/lib/permissions'
import { actionErrorMessage } from '@/data/people/actions'
import { formatPay } from '@/data/payroll/read'
import { useStatutoryActions, useStatutoryRules, useStatutorySettings } from '@/data/statutory/hooks'
import { SidePanel, Skeleton, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const rupees = (paise: number) => formatPay(paise / 100)
/** Basis points as a percentage: 1200 → "12%", 833 → "8.33%". */
const pct = (bp: number) => `${Number((bp / 100).toFixed(2))}%`
const ROUNDING = { nearest_rupee: 'to the nearest rupee', up_rupee: 'up to the next rupee' } as const
const KIND_NAME: Record<StatutoryKind, string> = { epf: 'EPF', esi: 'ESI', pt: 'Professional Tax' }
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const monthName = (mm: string) => MONTH_NAMES[Number(mm) - 1] ?? mm

/** A rule in plain words. */
function describe(kind: StatutoryKind, rule: StatutoryRuleByKind[StatutoryKind]): string[] {
  if (!rule.enabled) return ['Does not apply: nothing is deducted.']
  if (kind === 'epf') {
    const r = rule as EpfRule
    return [
      `Employee ${pct(r.employeeBp)}, employer ${pct(r.employerBp)} of PF wages (${r.wageCodes.join(' + ')}) up to ${rupees(r.wageCeilingPaise)} a month.`,
      r.epsBp === null ? 'Pension (EPS) share of the employer’s contribution: not set. The ECR file can’t be made until it is.' : `Of the employer’s share, ${pct(r.epsBp)} of the same wages goes to pension (EPS).`,
      `Each contribution is rounded ${ROUNDING[r.rounding]}.`,
    ]
  }
  if (kind === 'esi') {
    const r = rule as EsiRule
    return [`Employee ${pct(r.employeeBp)}, employer ${pct(r.employerBp)} of the pay of the month, for staff whose full monthly pay is ${rupees(r.wageCeilingPaise)} or less.`, `Each contribution is rounded ${ROUNDING[r.rounding]}.`]
  }
  const r = rule as PtRule
  return [
    `${r.state}: ${[...r.slabs]
      .sort((a, b) => a.fromPaise - b.fromPaise)
      .map(
        (s) =>
          `from ${rupees(s.fromPaise)} a month, ${s.amountPaise ? rupees(s.amountPaise) : 'nothing'}${Object.entries(s.monthAmounts ?? {})
            .map(([mm, paise]) => ` (${rupees(paise)} in ${monthName(mm)})`)
            .join('')}`,
      )
      .join('; ')}.`,
  ]
}

/**
 * The dated statutory rules (Prompt 30): what is in force this month, what is scheduled, where each came from, and
 * (for the payroll office) a change from a chosen month. A change never reaches a month whose payroll is locked.
 */
export function StatutoryRules() {
  const canManage = useCan('payroll.manage')
  const rules = useStatutoryRules()
  const settings = useStatutorySettings()
  const [editing, setEditing] = useState<StatutoryKind | null>(null)
  const data = rules.data

  return (
    <section aria-labelledby="rules-title" className="flex flex-col gap-3">
      <h2 id="rules-title" className="text-base font-bold text-ink">
        Rules {data ? `· in force in ${monthLabel(data.month)}` : ''}
      </h2>
      <p className="text-sm text-ink3">
        Rates, wage ceilings and slabs are dated rules. A change applies from the month you choose, never to a month whose payroll is locked. The starting figures are School OS's defaults: have your
        chartered accountant confirm each one before the school files anything.
      </p>
      {rules.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : !data ? null : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {(['epf', 'esi', 'pt'] as const).map((kind) => {
            const rule = data.inForce[kind]
            const origin = data.origins[kind]
            // What is on record beyond the rule in force: later versions, and any School OS default dated after the
            // school's own rule (it is not applied while the school has its own, and must stay in view).
            const later = data.versions.filter(
              (v) => v.kind === kind && (v.effectiveMonth > data.month || (origin?.origin === 'school' && v.origin === 'platform' && v.effectiveMonth > origin.effectiveMonth)),
            )
            const source = data.versions.find((v) => v.kind === kind && origin && v.origin === origin.origin && v.effectiveMonth === origin.effectiveMonth)
            return (
              <section key={kind} aria-labelledby={`rule-${kind}`} className="flex flex-col gap-2 rounded-card border border-line bg-paper p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 id={`rule-${kind}`} className="text-sm font-bold text-ink">
                    {KIND_NAME[kind]}
                  </h3>
                  {origin && (
                    <StatusPill variant="neutral" size="sm">
                      {origin.origin === 'school' ? 'School’s own rule' : 'School OS default'} · from {monthLabel(origin.effectiveMonth)}
                    </StatusPill>
                  )}
                </div>
                {rule ? (
                  <ul className="flex flex-col gap-1 text-sm text-ink2">
                    {describe(kind, rule).map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-ink2">
                    {kind === 'pt'
                      ? data.state
                        ? `No slabs are set for ${data.state}: no professional tax is deducted until the school enters them.`
                        : 'The school’s state isn’t set (Settings → School profile), so no slab applies.'
                      : 'No rule is in force: nothing is deducted.'}
                  </p>
                )}
                {source?.note && <p className="text-xs text-ink3">{source.note}</p>}
                {later.map((v) => (
                  <p key={`${v.origin}-${v.effectiveMonth}`} className="text-xs text-ink2">
                    <span className="font-semibold">From {monthLabel(v.effectiveMonth)}</span> (
                    {v.origin === 'school'
                      ? `entered by ${v.byName ?? 'the school'}`
                      : data.versions.some((x) => x.kind === kind && x.origin === 'school')
                        ? 'a newer School OS default: NOT applied, because the school has its own rule. Check it with your accountant and save a rule from that month to take it up'
                        : 'School OS default'}
                    ): {describe(kind, v.rule).join(' ')}
                  </p>
                ))}
                {canManage && (
                  <Button variant="outline" size="sm" className="mt-auto self-start" onClick={() => setEditing(kind)}>
                    Change from a month
                  </Button>
                )}
              </section>
            )
          })}
        </div>
      )}
      {settings.data && <Registrations key={`${settings.data.tan}|${settings.data.ptRegistration}`} settings={settings.data} canManage={canManage} />}
      {editing && data && <RulePanel key={editing} kind={editing} data={data} onClose={() => setEditing(null)} />}
    </section>
  )
}

function Registrations({ settings, canManage }: { settings: ApiStatutorySettings; canManage: boolean }) {
  const { saveSettings } = useStatutoryActions()
  const [tan, setTan] = useState(settings.tan ?? '')
  const [pt, setPt] = useState(settings.ptRegistration ?? '')
  const [busy, setBusy] = useState(false)
  const tanError = tan && !TAN.test(tan) ? 'A TAN is four letters, five digits and a letter.' : ''
  const ptError = pt && !PT_REGISTRATION.test(pt) ? 'Capitals, digits, / and -; 5 to 25 characters.' : ''
  const changed = tan !== (settings.tan ?? '') || pt !== (settings.ptRegistration ?? '')

  async function save() {
    if (busy || tanError || ptError) return
    setBusy(true)
    try {
      await saveSettings({ tan: tan || null, ptRegistration: pt || null })
      toast.success('Registrations saved')
    } catch (e) {
      toast.error('Registrations not saved', { description: actionErrorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="reg-title" className="rounded-card border border-line bg-paper p-4">
      <h3 id="reg-title" className="text-sm font-bold text-ink">
        School registrations
      </h3>
      <p className="mt-1 text-xs text-ink3">Printed on the TDS files and the professional tax statement. State: {settings.state ?? 'not set'} (Settings → School profile).</p>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-start">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="reg-tan" className="text-ink2">
            TAN
          </Label>
          <Input id="reg-tan" value={tan} disabled={!canManage} placeholder="BLRA12345B" autoComplete="off" aria-invalid={Boolean(tanError) || undefined} onChange={(e) => setTan(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10))} />
          {tanError && <p className="text-xs font-medium text-bad">{tanError}</p>}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="reg-pt" className="text-ink2">
            Professional tax registration
          </Label>
          <Input id="reg-pt" value={pt} disabled={!canManage} autoComplete="off" aria-invalid={Boolean(ptError) || undefined} onChange={(e) => setPt(e.target.value.toUpperCase().replace(/[^A-Z0-9/-]/g, '').slice(0, 25))} />
          {ptError && <p className="text-xs font-medium text-bad">{ptError}</p>}
        </div>
        {canManage && (
          <Button className="sm:mt-[26px]" disabled={busy || !changed || Boolean(tanError || ptError)} onClick={() => void save()}>
            Save registrations
          </Button>
        )}
      </div>
    </section>
  )
}

const toPaise = (rupeesText: string) => Math.round(Number(rupeesText || '0') * 100)
const toBp = (percentText: string) => Math.round(Number(percentText || '0') * 100)
const money = (v: string) => v.replace(/[^0-9.]/g, '').slice(0, 12)

function RulePanel({ kind, data, onClose }: { kind: StatutoryKind; data: ApiStatutoryRules; onClose: () => void }) {
  const { changeRule } = useStatutoryActions()
  // The first month a change can reach: the month after the latest locked run (the month payroll is being worked on).
  const first = data.earliestEffectiveMonth ?? data.month
  const months = Array.from({ length: 13 }, (_, i) => addMonths(data.earliestEffectiveMonth ?? addMonths(data.month, -6), i)).filter((mo) => mo >= (data.earliestEffectiveMonth ?? '0000-00'))
  const [effectiveMonth, setEffectiveMonth] = useState(months.includes(first) ? first : months[0]!)
  // The form starts from the rule IN FORCE at the chosen month (the school's own when it has one, as payroll reads
  // it), so a change is a change to what applies, never a School OS default quietly put in its place.
  const inForceAt = (versions: readonly ApiRuleVersion[]) =>
    ruleInForce(
      versions.filter((v) => v.kind === kind),
      effectiveMonth,
    )?.rule ?? data.inForce[kind]
  const start = inForceAt(data.versions)
  const epf = start as EpfRule | null
  const esi = start as EsiRule | null
  const pt = start as PtRule | null
  const [enabled, setEnabled] = useState(start?.enabled ?? true)
  const [employee, setEmployee] = useState(kind === 'pt' ? '' : String(((kind === 'epf' ? epf?.employeeBp : esi?.employeeBp) ?? 0) / 100))
  const [employer, setEmployer] = useState(kind === 'pt' ? '' : String(((kind === 'epf' ? epf?.employerBp : esi?.employerBp) ?? 0) / 100))
  const [eps, setEps] = useState(kind === 'epf' && epf?.epsBp != null ? String(epf.epsBp / 100) : '')
  const [ceiling, setCeiling] = useState(kind === 'pt' ? '' : String(((kind === 'epf' ? epf?.wageCeilingPaise : esi?.wageCeilingPaise) ?? 0) / 100))
  const [wageCodes, setWageCodes] = useState(kind === 'epf' ? (epf?.wageCodes ?? ['basic']).join(', ') : '')
  const [rounding, setRounding] = useState<EpfRule['rounding']>(kind === 'pt' ? 'nearest_rupee' : ((kind === 'epf' ? epf?.rounding : esi?.rounding) ?? 'nearest_rupee'))
  // A slab may take a different amount in one named month (the form edits one such month a slab).
  const [slabs, setSlabs] = useState(
    kind === 'pt'
      ? [...(pt?.slabs ?? [{ fromPaise: 0, amountPaise: 0 }])]
          .sort((a, b) => a.fromPaise - b.fromPaise)
          .map((s) => {
            // One month's amount is edited here; any others the slab has are carried through untouched.
            const [[mm, paise] = ['', undefined], ...rest] = Object.entries(s.monthAmounts ?? {}).sort(([a], [b]) => a.localeCompare(b))
            return {
              from: String(s.fromPaise / 100),
              amount: String(s.amountPaise / 100),
              month: mm,
              monthAmount: paise === undefined ? '' : String(paise / 100),
              others: Object.fromEntries(rest) as Record<string, number>,
            }
          })
      : [],
  )
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)

  const dueDay = start?.dueDay ?? null
  const rule: StatutoryRuleByKind[StatutoryKind] =
    kind === 'epf'
      ? {
          enabled,
          employeeBp: toBp(employee),
          employerBp: toBp(employer),
          epsBp: eps === '' ? null : toBp(eps),
          wageCeilingPaise: toPaise(ceiling),
          wageCodes: wageCodes
            .split(',')
            .map((c) => c.trim().toLowerCase())
            .filter(Boolean),
          rounding,
          dueDay,
        }
      : kind === 'esi'
        ? { enabled, employeeBp: toBp(employee), employerBp: toBp(employer), wageCeilingPaise: toPaise(ceiling), rounding, dueDay }
        : {
            enabled,
            state: data.state ?? '',
            slabs: slabs.map((s) => ({
              fromPaise: toPaise(s.from),
              amountPaise: toPaise(s.amount),
              ...(Object.keys(s.others).length || (s.month && s.monthAmount !== '')
                ? { monthAmounts: { ...s.others, ...(s.month && s.monthAmount !== '' ? { [s.month]: toPaise(s.monthAmount) } : {}) } }
                : {}),
            })),
            dueDay,
          }
  const problem = kind === 'pt' && !data.state ? 'Set the school’s state on its profile first: professional tax is a state’s.' : ruleProblem(kind, rule as never)

  async function save() {
    setTried(true)
    if (busy || problem) return
    setBusy(true)
    try {
      await changeRule(kind, { effectiveMonth, rule: rule as never, note: note.trim() || null })
      toast.success(`${KIND_NAME[kind]} rule saved`, { description: `Applies from ${monthLabel(effectiveMonth)}. Earlier months keep the rule they had.` })
      onClose()
    } catch (e) {
      toast.error(`${KIND_NAME[kind]} rule not saved`, { description: actionErrorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  const field = (id: string, label: string, value: string, set: (v: string) => void, hint?: string) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`rule-${id}`} className="text-ink2">
        {label}
      </Label>
      <Input id={`rule-${id}`} value={value} inputMode="decimal" autoComplete="off" disabled={!enabled} onChange={(e) => set(money(e.target.value))} />
      {hint && <p className="text-xs text-ink3">{hint}</p>}
    </div>
  )

  return (
    <SidePanel
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Change the ${KIND_NAME[kind]} rule`}
      description="The change applies from the month you choose. Months already locked keep the rule they were locked with."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            Save rule
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="rule-month" className="text-ink2">
            Applies from
          </Label>
          <Select value={effectiveMonth} onValueChange={setEffectiveMonth}>
            <SelectTrigger id="rule-month" className="w-full bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {months.map((mo) => (
                <SelectItem key={mo} value={mo}>
                  {monthLabel(mo)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {data.earliestEffectiveMonth && <p className="text-xs text-ink3">Payroll is locked up to {monthLabel(addMonths(data.earliestEffectiveMonth, -1))}.</p>}
        </div>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {KIND_NAME[kind]} applies to this school from that month
        </label>
        {kind !== 'pt' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              {field('employee', 'Employee rate (%)', employee, setEmployee)}
              {field('employer', 'Employer rate (%)', employer, setEmployer)}
            </div>
            {kind === 'epf' && field('eps', 'Pension (EPS) share of the employer’s rate (%)', eps, setEps, 'Leave empty if it is not known yet: the ECR file can’t be made without it.')}
            {field('ceiling', 'Wage ceiling (₹ a month)', ceiling, setCeiling)}
            {kind === 'epf' && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="rule-codes" className="text-ink2">
                  PF wage components
                </Label>
                <Input id="rule-codes" value={wageCodes} disabled={!enabled} autoComplete="off" onChange={(e) => setWageCodes(e.target.value.slice(0, 120))} />
                <p className="text-xs text-ink3">Earning codes separated by commas, as in the salary structures: basic, da.</p>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rule-rounding" className="text-ink2">
                A contribution is rounded
              </Label>
              <Select value={rounding} disabled={!enabled} onValueChange={(v) => setRounding(v as EpfRule['rounding'])}>
                <SelectTrigger id="rule-rounding" className="w-full bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="nearest_rupee">To the nearest rupee</SelectItem>
                  <SelectItem value="up_rupee">Up to the next rupee</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </>
        )}
        {kind === 'pt' && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-ink2">Slabs for {data.state ?? 'the school’s state'}: the tax a month on gross pay from each amount.</p>
            {slabs.map((s, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`slab-from-${i}`} className="text-ink2">
                    Gross pay from (₹)
                  </Label>
                  <Input id={`slab-from-${i}`} value={s.from} inputMode="decimal" disabled={!enabled} onChange={(e) => setSlabs((list) => list.map((x, j) => (j === i ? { ...x, from: money(e.target.value) } : x)))} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`slab-amount-${i}`} className="text-ink2">
                    Tax a month (₹)
                  </Label>
                  <Input id={`slab-amount-${i}`} value={s.amount} inputMode="decimal" disabled={!enabled} onChange={(e) => setSlabs((list) => list.map((x, j) => (j === i ? { ...x, amount: money(e.target.value) } : x)))} />
                </div>
                <Button variant="ghost" size="icon" aria-label={`Remove slab ${i + 1}`} disabled={!enabled || slabs.length === 1} onClick={() => setSlabs((list) => list.filter((_, j) => j !== i))}>
                  <Trash2 />
                </Button>
                <div className="col-span-3 grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`slab-month-${i}`} className="text-ink2">
                      A different amount in
                    </Label>
                    <Select value={s.month || 'none'} disabled={!enabled} onValueChange={(v) => setSlabs((list) => list.map((x, j) => (j === i ? { ...x, month: v === 'none' ? '' : v } : x)))}>
                      <SelectTrigger id={`slab-month-${i}`} className="w-full bg-paper">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No month</SelectItem>
                        {MONTH_NAMES.map((name, m) => (
                          <SelectItem key={name} value={String(m + 1).padStart(2, '0')}>
                            {name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`slab-month-amount-${i}`} className="text-ink2">
                      Tax that month (₹)
                    </Label>
                    <Input id={`slab-month-amount-${i}`} value={s.monthAmount} inputMode="decimal" disabled={!enabled || !s.month} onChange={(e) => setSlabs((list) => list.map((x, j) => (j === i ? { ...x, monthAmount: money(e.target.value) } : x)))} />
                  </div>
                  {Object.keys(s.others).length > 0 && (
                    <p className="col-span-2 text-xs text-ink3">
                      Also kept as they are:{' '}
                      {Object.entries(s.others)
                        .map(([mm, paise]) => `${rupees(paise)} in ${monthName(mm)}`)
                        .join(', ')}
                      .
                    </p>
                  )}
                </div>
              </div>
            ))}
            <Button variant="outline" size="sm" className="self-start" disabled={!enabled || slabs.length >= 12} onClick={() => setSlabs((list) => [...list, { from: '', amount: '', month: '', monthAmount: '', others: {} }])}>
              <Plus />
              Add slab
            </Button>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="rule-note" className="text-ink2">
            Why (optional)
          </Label>
          <Input id="rule-note" value={note} autoComplete="off" placeholder="The notification, or your accountant's advice" onChange={(e) => setNote(e.target.value.slice(0, 300))} />
        </div>
        {tried && problem && <p className="text-sm font-medium text-bad">{problem}</p>}
      </div>
    </SidePanel>
  )
}
