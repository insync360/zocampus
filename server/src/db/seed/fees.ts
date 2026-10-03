// Loads a seed school's fees (Prompt 16), inside loadSchool's withSchool transaction, through the same code the API
// uses: structures through writeStructureVersion, accounts through generateAccounts (so the sibling rule is the API's),
// then the payments made before School OS as imported_payment ledger entries (never receipts: those are Prompt 17's
// gapless series, which goes on from the school's last receipt number: receiptSeries). Ids derive from the seed's
// keys, so a re-seed finds what it loaded and adds only what is missing; a structure, rule or route fee the school has
// changed since stays as the school left it.
import { eq } from 'drizzle-orm'
import type { ConcessionLine } from '@shared/fee-ledger'
import {
  concessionRequests,
  concessionRules,
  feeAccounts,
  lateFeeRules,
  ledgerEntries,
  oneTimeHeads,
  routeFees,
  studentRoutes,
} from '../fees-schema'
import { numberSeries } from '../onboarding-schema'
import type { SchoolScope } from '../school-scope'
import { generateAccounts } from '../../fees/accounts'
import { latestStructures, writeStructureVersion, type FeeActor } from '../../fees/setup'
import type { SeedData } from './data'

type Fees = NonNullable<SeedData['fees']>
const paise = (rupees: number) => Math.round(rupees * 100)

/** Who the demo's fee records name. */
export const SEED_FEE_ACTOR: FeeActor = { userId: null, name: 'Demo data (seed)' }

export async function loadFees(
  scope: SchoolScope,
  fees: Fees,
  ctx: {
    id: (kind: string, key: string) => string
    yearId: (label: string) => string
    currentYear: { label: string; startsOn: string }
    classId: (name: string) => string
  },
): Promise<void> {
  const { tx, schoolId } = scope
  const { id } = ctx
  const currentYearId = ctx.yearId(ctx.currentYear.label)

  // Structures: version 1 from the seed, only for a class and year that has none (an edited one stays).
  for (const s of fees.structures) {
    const yearId = ctx.yearId(s.year)
    const classId = ctx.classId(s.className)
    if ((await latestStructures(scope, yearId, classId)).size) continue
    await writeStructureVersion(scope, {
      yearId,
      classId,
      baseVersion: null,
      heads: s.heads.map((h) => ({
        name: h.name,
        category: h.category,
        amountPaise: paise(h.amount),
        frequency: h.frequency,
      })),
      instalments: s.instalments.map((p, i) => ({ seq: i + 1, name: p.name, dueDate: p.dueDate })),
      source: 'seed',
      actor: SEED_FEE_ACTOR,
      newId: (kind, key) => id(`fee-${kind}`, `${s.year}:${key}`),
    })
  }

  if (fees.routeFees.length) {
    await tx
      .insert(routeFees)
      .values(
        fees.routeFees.map((r) => ({
          id: id('route-fee', `${ctx.currentYear.label}:${r.key}`),
          schoolId,
          academicYearId: currentYearId,
          routeKey: r.key,
          name: r.name,
          area: r.area ?? null,
          amountPaise: paise(r.amount),
        })),
      )
      .onConflictDoNothing()
  }
  if (fees.studentRoutes.length) {
    await tx
      .insert(studentRoutes)
      .values(
        fees.studentRoutes.map((r) => ({
          schoolId,
          academicYearId: currentYearId,
          studentId: id('student', r.studentKey),
          routeFeeId: id('route-fee', `${ctx.currentYear.label}:${r.routeKey}`),
        })),
      )
      .onConflictDoNothing()
  }
  if (fees.oneTimeHeads.length) {
    await tx
      .insert(oneTimeHeads)
      .values(
        fees.oneTimeHeads.map((h, i) => ({
          id: id('one-time-head', `${ctx.currentYear.label}:${i + 1}`),
          schoolId,
          academicYearId: currentYearId,
          position: i + 1,
          name: h.name,
          amountPaise: paise(h.amount),
          refundable: h.refundable,
          note: h.note || null,
        })),
      )
      .onConflictDoNothing()
  }
  const ruleId = (key: string) => id('concession-rule', `${ctx.currentYear.label}:${key}:1`)
  if (fees.concessionRules.length) {
    // One millisecond apart, so the Concessions tab lists the rules in the file's order (a switch's new version keeps
    // its rule's place: the tab orders rules by when they were first made).
    const made = Date.parse(`${ctx.currentYear.startsOn}T00:00:00+05:30`)
    await tx
      .insert(concessionRules)
      .values(
        fees.concessionRules.map((r, i) => ({
          id: ruleId(r.key),
          schoolId,
          academicYearId: currentYearId,
          ruleKey: r.key,
          version: 1,
          name: r.name,
          kind: r.kind,
          percentBp: r.kind === 'percent' ? Math.round(r.value * 100) : null,
          amountPaise: r.kind === 'fixed' ? paise(r.value) : null,
          capPaise: r.kind === 'percent' && r.cap ? paise(r.cap) : null,
          appliesTo: r.appliesTo,
          automatic: r.automatic ?? null,
          eligibility: r.eligibility,
          approverRole: r.approver,
          active: r.active,
          createdBy: null,
          createdByName: SEED_FEE_ACTOR.name,
          createdAt: new Date(made + i),
        })),
      )
      .onConflictDoNothing()
  }

  // Accounts for every enrolled student, by the API's own generation (a re-seed skips students who have one).
  const nameOf = new Map(fees.concessionRules.map((r) => [r.key, r.name]))
  const approved = new Map<string, ConcessionLine[]>()
  for (const c of fees.approvedConcessions) {
    const studentId = id('student', c.studentKey)
    approved.set(studentId, [
      ...(approved.get(studentId) ?? []),
      { ruleId: ruleId(c.ruleKey), name: nameOf.get(c.ruleKey) ?? c.ruleKey, amountPaise: paise(c.amount) },
    ])
  }
  await generateAccounts(scope, {
    year: { id: currentYearId, label: ctx.currentYear.label, startsOn: ctx.currentYear.startsOn },
    effectiveOn: fees.accountsRaisedOn,
    actor: SEED_FEE_ACTOR,
    approved,
    newId: (kind, key) => id(`fee-${kind}`, key),
  })

  // Prompt 18: the late-fee rule (version 1) and the concession requests waiting for approval (a re-seed adds only
  // what is missing; a request decided since stays decided: decisions are rows of their own).
  if (fees.lateFeeRule) {
    const rule = fees.lateFeeRule
    await tx
      .insert(lateFeeRules)
      .values({
        id: id('late-fee-rule', `${ctx.currentYear.label}:1`),
        schoolId,
        academicYearId: currentYearId,
        version: 1,
        kind: rule.kind,
        amountPaise: rule.kind === 'fixed' ? paise(rule.value) : null,
        percentBp: rule.kind === 'percent' ? Math.round(rule.value * 100) : null,
        per: rule.per,
        graceDays: rule.graceDays,
        capPaise: rule.cap ? paise(rule.cap) : null,
        active: rule.active,
        effectiveFrom: rule.effectiveFrom,
        createdBy: null,
        createdByName: SEED_FEE_ACTOR.name,
      })
      .onConflictDoNothing()
  }
  if (fees.concessionRequests?.length) {
    const accounts = await tx
      .select({ id: feeAccounts.id, studentId: feeAccounts.studentId })
      .from(feeAccounts)
      .where(eq(feeAccounts.academicYearId, currentYearId))
    const accountOf = new Map(accounts.map((a) => [a.studentId, a.id]))
    const rows = fees.concessionRequests.flatMap((q) => {
      const accountId = accountOf.get(id('student', q.studentKey))
      if (!accountId) return []
      return [
        {
          id: id('concession-request', q.key),
          schoolId,
          accountId,
          ruleId: ruleId(q.ruleKey),
          amountPaise: paise(q.amount),
          reason: q.reason,
          requestedOn: q.requestedOn,
          requestedAt: new Date(`${q.requestedOn}T10:00:00+05:30`),
          requestedBy: null,
          requestedByName: q.requestedByName,
        },
      ]
    })
    if (rows.length) await tx.insert(concessionRequests).values(rows).onConflictDoNothing()
  }

  // The receipt series goes on from where the school's records left off (never rewound: a series row already there,
  // which the counter may have moved on, is left as it is).
  if (fees.receiptSeries) {
    await tx
      .insert(numberSeries)
      .values({
        id: id('number-series', `receipt:${fees.receiptSeries.financialYear}`),
        schoolId,
        kind: 'receipt',
        financialYear: fees.receiptSeries.financialYear,
        nextValue: fees.receiptSeries.lastNumber + 1,
      })
      .onConflictDoNothing()
  }

  // Payments made before School OS: one imported_payment entry each, on the student's account this year.
  if (fees.priorPayments.length) {
    const accounts = await tx
      .select({ id: feeAccounts.id, studentId: feeAccounts.studentId })
      .from(feeAccounts)
      .where(eq(feeAccounts.academicYearId, currentYearId))
    const accountOf = new Map(accounts.map((a) => [a.studentId, a.id]))
    const rows = fees.priorPayments.flatMap((p) => {
      const accountId = accountOf.get(id('student', p.studentKey))
      if (!accountId) return []
      return [
        {
          id: id('ledger-entry', `prior-payment:${p.key}`),
          schoolId,
          accountId,
          entryType: 'imported_payment' as const,
          amountPaise: -paise(p.amount),
          effectiveOn: p.date,
          description: `${p.instalment} · paid before School OS`,
          note: 'Loaded with the demo school’s records; not a School OS receipt.',
          paymentMode: p.mode,
          createdBy: null,
          createdByName: SEED_FEE_ACTOR.name,
        },
      ]
    })
    for (let i = 0; i < rows.length; i += 500) {
      // A new row only: the ledger is append-only, so a re-seed never touches an entry it finds.
      await tx
        .insert(ledgerEntries)
        .values(rows.slice(i, i + 500))
        .onConflictDoNothing()
    }
  }
}
