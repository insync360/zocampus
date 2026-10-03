// Checks that the server's fee rules, run on the exported seed (server/db/seed/aarambh.json), give every one of the
// demo's 160 fee accounts exactly the mock's figures: the heads, the concessions (the sibling rule included), the
// annual fee, each instalment's amount and status on the mock's today, what is paid and what is due. Run by
// scripts/seed/__tests__/export-mock.test.ts (it needs the app's @/ alias, which Vitest's unit project doesn't have).
//
//   npx tsx --tsconfig scripts/seed/tsconfig.json scripts/seed/fee-figures.ts
import {
  accountHeads,
  allocateLedger,
  instalmentLines,
  percentConcession,
  siblingDiscountees,
  type ConcessionLine,
  type LedgerLine,
} from '@shared/fee-ledger'
import { TODAY_ISO } from '@/mock/data/school'
import { feeAccounts } from '@/mock/data/students'
import { buildAarambh } from './export-mock'

const paise = (rupees: number) => Math.round(rupees * 100)

export function checkFeeFigures(): string[] {
  const data = buildAarambh()
  const fees = data.fees
  const year = data.academicYears.find((y) => y.current)!.label
  const sectionClass = new Map(data.sections.map((s) => [s.key, s.className]))
  const guardiansOf = new Map<string, string[]>()
  for (const l of data.studentGuardians)
    guardiansOf.set(l.studentKey, [...(guardiansOf.get(l.studentKey) ?? []), l.guardianKey])
  const discounted = siblingDiscountees(
    data.students.map((s) => ({
      id: s.key,
      dob: s.dob,
      classOrder: Number(sectionClass.get(s.sectionKey)),
      admissionNo: s.admissionNo,
      guardianIds: guardiansOf.get(s.key) ?? [],
    })),
  )
  const sibling = fees.concessionRules.find((r) => r.automatic === 'sibling')!
  const routeFee = new Map(fees.routeFees.map((r) => [r.key, paise(r.amount)]))
  const routeOf = new Map(fees.studentRoutes.map((r) => [r.studentKey, r.routeKey]))
  const problems: string[] = []

  for (const s of data.students) {
    const mock = feeAccounts.find((a) => a.studentId === s.key)
    if (!mock) {
      problems.push(`${s.key}: no mock account`)
      continue
    }
    const structure = fees.structures.find((f) => f.year === year && f.className === sectionClass.get(s.sectionKey))!
    const plan = structure.instalments.map((i, n) => ({
      id: `i${n + 1}`,
      seq: n + 1,
      name: i.name,
      dueDate: i.dueDate,
    }))
    const route = routeOf.get(s.key)
    const heads = accountHeads(
      structure.heads.map((h) => ({ ...h, amountPaise: paise(h.amount) })),
      route ? routeFee.get(route)! : null,
    )
    const concessions: ConcessionLine[] = []
    if (discounted.has(s.key)) {
      const amount = percentConcession(
        { percentBp: sibling.value * 100, capPaise: paise(sibling.cap!), appliesTo: 'tuition' },
        heads,
      )
      concessions.push({ ruleId: 'sibling', name: sibling.name, amountPaise: amount })
    }
    for (const c of fees.approvedConcessions.filter((c) => c.studentKey === s.key)) {
      concessions.push({ ruleId: c.ruleKey, name: c.ruleKey, amountPaise: paise(c.amount) })
    }
    let n = 0
    const entries: LedgerLine[] = instalmentLines(heads, plan, concessions).flatMap((line) => [
      {
        id: `c${++n}`,
        type: 'charge' as const,
        amountPaise: line.chargePaise,
        instalmentId: line.instalmentId,
        effectiveOn: fees.accountsRaisedOn,
        reversesEntryId: null,
      },
      ...line.concessions.map((c) => ({
        id: `k${++n}`,
        type: 'concession' as const,
        amountPaise: -c.amountPaise,
        instalmentId: line.instalmentId,
        effectiveOn: fees.accountsRaisedOn,
        reversesEntryId: null,
        ruleId: c.ruleId,
      })),
    ])
    for (const p of fees.priorPayments.filter((p) => p.studentKey === s.key)) {
      entries.push({
        id: p.key,
        type: 'imported_payment',
        amountPaise: -paise(p.amount),
        instalmentId: null,
        effectiveOn: p.date,
        reversesEntryId: null,
      })
    }
    const read = allocateLedger(plan, entries, TODAY_ISO)
    const want = {
      heads: mock.heads.map((h) => `${h.name} ${paise(h.amount)}`),
      concessions: mock.concessions.map((c) => paise(c.amount)).sort(),
      annual: paise(mock.annualFee),
      paid: paise(mock.paid),
      due: paise(mock.due),
      instalments: mock.instalments.map(
        (i) =>
          `${i.name} ${paise(i.amount)} ${i.status} paid ${paise(i.status === 'paid' ? i.amount : (i.paidAmount ?? 0))}`,
      ),
    }
    const got = {
      heads: heads.map((h) => `${h.name} ${h.amountPaise}`),
      concessions: read.concessions.map((c) => c.amountPaise).sort(),
      annual: read.annualFeePaise,
      paid: read.paidPaise,
      due: read.balancePaise,
      instalments: read.instalments.map((i) => `${i.name} ${i.amountPaise} ${i.status} paid ${i.paidPaise}`),
    }
    if (JSON.stringify(want) !== JSON.stringify(got)) {
      problems.push(`${s.key}: mock ${JSON.stringify(want)} but the rules give ${JSON.stringify(got)}`)
    }
  }
  return problems
}

const problems = checkFeeFigures()
if (problems.length) {
  console.error(`${problems.length} fee accounts differ from the mock:\n${problems.slice(0, 20).join('\n')}`)
  process.exit(1)
}
console.log(`all ${feeAccounts.length} fee accounts match the mock`)
