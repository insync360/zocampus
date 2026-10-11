// Loads a seed school's payroll (Prompt 29), inside loadSchool's withSchool transaction: the salary templates (the
// defaults of shared/payroll.ts), each person's structure, salary bank accounts (sealed here, like the API seals
// them; skipped when the loader has no secrets), loans, and the months paid before School OS as HISTORY runs: locked
// and published, with their payslips exactly as they were paid.
//
// Everything is "where missing", and nothing in force in a locked month is written again (migration 0029 refuses it),
// so a re-seed keeps what the school has done since; --reset and the demo reset load it all again.
import { createHash } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import type { z } from 'zod'
import {
  DEFAULT_SALARY_TEMPLATES,
  DEFAULT_TEMPLATE_MONTH,
  daysInMonth,
  statutoryOf,
  type SalaryComponent,
} from '@shared/payroll'
import { IDENTIFIER_FIELDS } from '@shared/statutory'
import { ruleProblem, type StatutoryKind, type StatutoryRuleByKind } from '@shared/statutory-rules'
import type { AuthSecrets } from '../../auth/crypto'
import { accountFingerprint, sealAccount } from '../../payroll/bank'
import { identifierFingerprint, sealIdentifier } from '../../payroll/identifiers'
import { rulesFor, ruleVersions } from '../../payroll/statutory-rules'
import {
  payrollRuns,
  payslipLines,
  payslips,
  payslipStatutory,
  salaryTemplates,
  salaryTemplateVersions,
  schoolStatutorySettings,
  staffBankAccounts,
  staffLoans,
  staffSalaryStructures,
  staffStatutoryIds,
  statutoryRules,
} from '../payroll-schema'
import type { SchoolScope } from '../school-scope'
import type { seedDataSchema } from './data'

type Seed = z.output<typeof seedDataSchema>

const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`)
const paise = (rupees: number) => Math.round(rupees * 100)

export async function loadPayroll(
  { tx, schoolId }: SchoolScope,
  data: Pick<
    Seed,
    | 'salaryStructures'
    | 'staffBankAccounts'
    | 'staffLoans'
    | 'payrollHistory'
    | 'staff'
    | 'staffStatutoryIds'
    | 'statutory'
  >,
  ctx: { id: (kind: string, key: string) => string; secrets?: AuthSecrets },
): Promise<void> {
  const { id } = ctx
  if (!data.salaryStructures.length && !data.payrollHistory.length) return
  const staffByKey = new Map(data.staff.map((s) => [s.key, s]))
  const nameOf = (key: string | undefined, fallback: string) => (key && staffByKey.get(key)?.name) || fallback

  // Templates: the defaults, in force from the beginning. Only into a school that has none (the API may have written
  // them, and a version in a locked month can't be written again).
  const have = await tx.select({ id: salaryTemplates.id }).from(salaryTemplates)
  if (!have.length) {
    await tx.insert(salaryTemplates).values(
      DEFAULT_SALARY_TEMPLATES.map((t, i) => ({
        id: id('salary-template', t.key),
        schoolId,
        key: t.key,
        name: t.name,
        description: t.description,
        basicMinPaise: t.basicMinPaise,
        basicMaxPaise: t.basicMaxPaise,
        sortOrder: i + 1,
      })),
    )
    await tx.insert(salaryTemplateVersions).values(
      DEFAULT_SALARY_TEMPLATES.map((t) => ({
        id: id('salary-template-version', `${t.key}:${DEFAULT_TEMPLATE_MONTH}`),
        schoolId,
        templateId: id('salary-template', t.key),
        effectiveMonth: DEFAULT_TEMPLATE_MONTH,
        components: t.components,
        createdByName: 'School OS',
        createdAt: new Date('2000-01-01T00:00:00+05:30'),
      })),
    )
  }
  const templates = await tx.select({ id: salaryTemplates.id, key: salaryTemplates.key }).from(salaryTemplates)
  const templateId = new Map(templates.map((t) => [t.key, t.id]))

  const { rows: lockedRows } = await tx.execute<{ month: string | null }>(
    sql`SELECT payroll_last_locked_month(${schoolId}::uuid) AS month`,
  )
  const locked = lockedRows[0]?.month ?? null

  // Structures: where the person has none for that month, and the month isn't locked.
  const held = await tx
    .select({ staffId: staffSalaryStructures.staffId, month: staffSalaryStructures.effectiveMonth })
    .from(staffSalaryStructures)
  const existing = new Set(held.map((r) => `${r.staffId}|${r.month}`))
  const structures = data.salaryStructures
    .map((s) => ({
      id: id('salary-structure', `${s.staffKey}:${s.effectiveMonth}`),
      schoolId,
      staffId: id('staff', s.staffKey),
      effectiveMonth: s.effectiveMonth,
      templateId: s.templateKey ? (templateId.get(s.templateKey) ?? null) : null,
      basicPayPaise: paise(s.basicPay),
      tdsMonthlyPaise: paise(s.tdsMonthly ?? 0),
      createdByName: 'School OS',
      createdAt: at(`${s.effectiveMonth}-01`, '00:00'),
    }))
    .filter((s) => !existing.has(`${s.staffId}|${s.effectiveMonth}`) && (!locked || s.effectiveMonth > locked))
  if (structures.length) await tx.insert(staffSalaryStructures).values(structures)

  if (ctx.secrets && data.staffBankAccounts.length) {
    const secrets = ctx.secrets
    await tx
      .insert(staffBankAccounts)
      .values(
        data.staffBankAccounts.map((b) => {
          const staffId = id('staff', b.staffKey)
          return {
            schoolId,
            staffId,
            holderName: b.holderName,
            bankName: b.bankName,
            ifsc: b.ifsc,
            accountSealed: sealAccount(secrets, schoolId, staffId, b.accountNumber),
            accountLast4: b.accountNumber.slice(-4),
            accountFingerprint: accountFingerprint(secrets, schoolId, staffId, b.accountNumber),
            updatedByName: 'School OS',
          }
        }),
      )
      .onConflictDoNothing()
  }

  // Prompt 30: the school's registrations and its own dated statutory rules (a rule in force in a locked month can't
  // be written again, like a structure), and each person's identifiers, sealed here as the API seals them.
  if (data.statutory) {
    if (data.statutory.tan || data.statutory.ptRegistration) {
      await tx
        .insert(schoolStatutorySettings)
        .values({
          schoolId,
          tan: data.statutory.tan ?? null,
          ptRegistration: data.statutory.ptRegistration ?? null,
          updatedByName: 'School OS',
        })
        .onConflictDoNothing()
    }
    for (const r of data.statutory.rules) {
      const problem = ruleProblem(r.kind, r.rule as unknown as StatutoryRuleByKind[StatutoryKind])
      if (problem) throw new Error(`Seed statutory rule ${r.kind} from ${r.effectiveMonth}: ${problem}`)
      if (locked && r.effectiveMonth <= locked) continue
      await tx
        .insert(statutoryRules)
        .values({
          id: id('statutory-rule', `${r.kind}:${r.effectiveMonth}`),
          schoolId,
          kind: r.kind,
          effectiveMonth: r.effectiveMonth,
          rule: r.rule,
          note: r.note ?? null,
          createdByName: 'School OS',
          createdAt: at(`${r.effectiveMonth}-01`, '00:00'),
        })
        .onConflictDoNothing()
    }
  }
  if (ctx.secrets && data.staffStatutoryIds.length) {
    const secrets = ctx.secrets
    await tx
      .insert(staffStatutoryIds)
      .values(
        data.staffStatutoryIds.map((s) => {
          const staffId = id('staff', s.staffKey)
          const sealed = Object.fromEntries(
            IDENTIFIER_FIELDS.flatMap((field) => {
              const value = s[field]
              const column = field === 'esiIp' ? 'esiIp' : field
              return value
                ? [
                    [`${column}Sealed`, sealIdentifier(secrets, schoolId, staffId, field, value)],
                    [`${column}Last4`, value.slice(-4)],
                    [`${column}Fingerprint`, identifierFingerprint(secrets, schoolId, field, value)],
                  ]
                : []
            }),
          )
          return { schoolId, staffId, updatedByName: 'School OS', ...sealed }
        }),
      )
      .onConflictDoNothing()
  }

  if (data.staffLoans.length) {
    await tx
      .insert(staffLoans)
      .values(
        data.staffLoans.map((l) => ({
          id: id('staff-loan', l.key),
          schoolId,
          staffId: id('staff', l.staffKey),
          kind: l.kind,
          description: l.description,
          principalPaise: paise(l.principal),
          instalmentPaise: paise(l.instalment),
          startMonth: l.startMonth,
          createdByName: nameOf(l.createdByKey, 'Accounts'),
          createdAt: at(l.createdOn, '11:00'),
        })),
      )
      .onConflictDoNothing()
  }

  // History: each month as it was paid, oldest first (months only go forward). A month at or before the school's
  // latest run stays as it is.
  const { rows: latestRows } = await tx.execute<{ month: string | null }>(
    sql`SELECT max(month) AS month FROM payroll_runs`,
  )
  const latest = latestRows[0]?.month ?? null
  // The rules each history month is recorded under: the dated rules in force in it (the platform's, and the school's
  // own loaded above).
  const { versions: ruleRows } = await ruleVersions({ tx, schoolId })
  for (const h of [...data.payrollHistory].sort((a, b) => a.month.localeCompare(b.month))) {
    if (latest && h.month <= latest) continue
    const runId = id('payroll-run', h.month)
    const monthDays = daysInMonth(h.month)
    const by = nameOf(h.lockedByKey, 'Accounts')
    await tx.insert(payrollRuns).values({
      id: runId,
      schoolId,
      month: h.month,
      origin: 'history',
      status: 'draft',
      monthDays,
      createdByName: by,
      createdAt: at(h.lockedOn, '10:00'),
    })
    const slipRows: (typeof payslips.$inferInsert)[] = []
    const lineRows: (typeof payslipLines.$inferInsert)[] = []
    const statutoryRows: (typeof payslipStatutory.$inferInsert)[] = []
    const statutory = rulesFor(ruleRows, h.month)
    for (const p of h.payslips) {
      const person = staffByKey.get(p.staffKey)
      if (!person) throw new Error(`Seed payslip ${h.month} names staff ${p.staffKey}, which the seed does not have`)
      const slipId = id('payslip', `${h.month}:${p.staffKey}`)
      const gross = p.earnings.reduce((s, l) => s + paise(l.amount), 0)
      const deductions = p.deductions.reduce((s, l) => s + paise(l.amount), 0)
      slipRows.push({
        id: slipId,
        schoolId,
        runId,
        staffId: id('staff', p.staffKey),
        month: h.month,
        employeeId: person.employeeId,
        staffName: person.name,
        designation: person.designation ?? null,
        department: person.department ?? null,
        joiningDate: person.joiningDate,
        monthDays,
        paidHalfDays: monthDays * 2,
        lopHalfDays: 0,
        lopLeaveHalfDays: 0,
        lopAttendanceHalfDays: 0,
        notEmployedHalfDays: 0,
        fullEarnings: p.earnings.map((l) => paise(l.amount)),
        grossPaise: gross,
        deductionsPaise: deductions,
        netPaise: gross - deductions,
      })
      // The month under the statutory rules (migration 0032). A history payslip is recorded AS PAID: the rules work
      // out the wages and the employer's side, and what they say the employee paid must be what the payslip took. A
      // seed payslip that disagrees with the dated rule is a mistake in the seed, not something to load quietly.
      const taken = (code: string) =>
        p.deductions.filter((l) => l.code === code).reduce((s, l) => s + paise(l.amount), 0)
      const markers: SalaryComponent[] = ['pf', 'pt']
        .filter((code) => taken(code) > 0)
        .map((code) => ({ code, name: code, type: 'deduction', pay: 'fixed', calc: 'amount', value: 0 }))
      const st = statutoryOf(
        statutory.rules,
        h.month,
        markers,
        p.earnings.map((l) => ({ code: l.code, amountPaise: paise(l.amount), fullPaise: paise(l.amount) })),
      )
      for (const [code, byRule] of [
        ['pf', st.own.pfEmployeePaise],
        ['esi', st.own.esiEmployeePaise],
        ['pt', st.own.ptPaise],
      ] as const) {
        if (taken(code) !== byRule) {
          throw new Error(
            `Seed payslip ${h.month} for ${p.staffKey}: ${code} is ${taken(code) / 100}, the dated rule gives ${byRule / 100}`,
          )
        }
      }
      statutoryRows.push({
        id: id('payslip-statutory', `${h.month}:${p.staffKey}`),
        schoolId,
        payslipId: slipId,
        runId,
        staffId: id('staff', p.staffKey),
        forMonth: h.month,
        own: true,
        pfApplies: st.pfApplies,
        esiApplies: st.esiApplies,
        ptApplies: st.ptApplies,
        grossWagesPaise: gross,
        ...st.own,
        tdsPaise: taken('tds'),
        ncpDays: 0,
        pfFull: st.pfFull,
      })
      const lines = [
        ...p.earnings.map((l) => ({ ...l, kind: 'earning' as const })),
        ...p.deductions.map((l) => ({ ...l, kind: 'deduction' as const })),
      ]
      lines.forEach((l, i) =>
        lineRows.push({
          id: id('payslip-line', `${h.month}:${p.staffKey}:${i}`),
          schoolId,
          payslipId: slipId,
          runId,
          kind: l.kind,
          code: l.code,
          label: l.name,
          amountPaise: paise(l.amount),
          fullPaise: l.kind === 'earning' ? paise(l.amount) : null,
          sort: i,
        }),
      )
    }
    for (let i = 0; i < slipRows.length; i += 200) await tx.insert(payslips).values(slipRows.slice(i, i + 200))
    for (let i = 0; i < lineRows.length; i += 500) await tx.insert(payslipLines).values(lineRows.slice(i, i + 500))
    for (let i = 0; i < statutoryRows.length; i += 200) {
      await tx.insert(payslipStatutory).values(statutoryRows.slice(i, i + 200))
    }
    const total = (pick: (s: (typeof slipRows)[number]) => number) => slipRows.reduce((sum, s) => sum + pick(s), 0)
    // Through the state machine, like any run: calculated, locked (the database checks the sums), published.
    await tx
      .update(payrollRuns)
      .set({
        status: 'calculated',
        asOf: h.lockedOn,
        calcDigest: createHash('sha256').update(`history:${schoolId}:${h.month}`).digest('hex'),
        headcount: slipRows.length,
        grossPaise: total((s) => s.grossPaise),
        deductionsPaise: total((s) => s.deductionsPaise),
        netPaise: total((s) => s.netPaise),
        calculatedByName: by,
        calculatedAt: at(h.lockedOn, '10:00'),
        // The rules the month is recorded under stay with it, like a run calculated here.
        statutory,
      })
      .where(eq(payrollRuns.id, runId))
    await tx
      .update(payrollRuns)
      .set({ status: 'locked', payDate: h.paidOn, lockedByName: by, lockedAt: at(h.lockedOn, '17:00') })
      .where(eq(payrollRuns.id, runId))
    await tx
      .update(payrollRuns)
      .set({ status: 'published', publishedByName: by, publishedAt: at(h.payslipsOn, '10:00') })
      .where(eq(payrollRuns.id, runId))
  }
}
