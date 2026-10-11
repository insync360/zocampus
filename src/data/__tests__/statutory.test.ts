// Prompt 30's data layer: the statutory API's calls (paths, bodies, an Idempotency-Key on every write), a download
// saved under the file's own name, a revealed identifier handed to the caller and never cached, and a structure's
// preview that takes PF, ESI and professional tax by the rules the server sent. The API client is a stub.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryClient } from '@tanstack/react-query'
import { DEFAULT_SALARY_TEMPLATES, type ApiSalarySetup } from '@shared/payroll'
import type { StatutoryRules } from '@shared/statutory-rules'
import type { ApiClient } from '@/lib/api'
import { usePayrollCache } from '@/store/payrollCache'
import { useSession } from '@/store/session'
import { createPayrollApi } from '@/data/payroll/api'
import { loadSalarySetup } from '@/data/payroll/loaders'
import { cachedSalaryPreview } from '@/data/payroll/read'
import { createStatutoryApi } from '@/data/statutory/api'
import { statutoryActions, statutoryKeys } from '@/data/statutory/hooks'

interface Call {
  method: string
  path: string
  body?: unknown
  query?: unknown
  key?: string
}

function stub(answers: Record<string, unknown> = {}) {
  const calls: Call[] = []
  const answer = (path: string) => {
    const found = Object.entries(answers).find(([suffix]) => path.endsWith(suffix))
    return Promise.resolve(found ? found[1] : {})
  }
  const client = {
    get: (path: string, options?: { query?: unknown }) => (calls.push({ method: 'GET', path, query: options?.query }), answer(path)),
    post: (path: string, body?: unknown, options?: { idempotencyKey?: string }) => (calls.push({ method: 'POST', path, body, key: options?.idempotencyKey }), answer(path)),
    put: (path: string, body?: unknown, options?: { idempotencyKey?: string }) => (calls.push({ method: 'PUT', path, body, key: options?.idempotencyKey }), answer(path)),
    postForFile: (path: string, body?: unknown) => (calls.push({ method: 'FILE', path, body }), Promise.resolve(new Blob(['x']))),
  } as unknown as ApiClient
  return { client, calls }
}

const invalidated: unknown[] = []
const queries = { invalidateQueries: (q: { queryKey: unknown }) => (invalidated.push(q.queryKey), Promise.resolve()) } as unknown as QueryClient

const RULES: StatutoryRules = {
  epf: { enabled: true, employeeBp: 1000, employerBp: 1000, epsBp: null, wageCeilingPaise: 1_500_000, wageCodes: ['basic'], rounding: 'nearest_rupee', dueDay: 15 },
  esi: { enabled: true, employeeBp: 75, employerBp: 325, wageCeilingPaise: 2_100_000, rounding: 'up_rupee', dueDay: 15 },
  pt: null,
}

beforeEach(() => {
  invalidated.length = 0
  usePayrollCache.getState().reset()
  useSession.setState({ school: { name: 'Aarambh Public School', subdomain: 'aarambh' } })
})

describe('statutory API calls', () => {
  it('reads go to their paths with the month or year', async () => {
    const { client, calls } = stub()
    const api = createStatutoryApi(client)
    await api.month('2026-09')
    await api.tds('2026-10')
    await api.form16('2026-27')
    await api.form16()
    await api.rules()
    await api.identifiers()
    expect(calls.map((c) => [c.path, c.query])).toEqual([
      ['/v1/payroll/statutory', { month: '2026-09' }],
      ['/v1/payroll/statutory/tds', { month: '2026-10' }],
      ['/v1/payroll/statutory/form16', { fy: '2026-27' }],
      ['/v1/payroll/statutory/form16', {}],
      ['/v1/payroll/statutory/rules', undefined],
      ['/v1/payroll/statutory/identifiers', undefined],
    ])
  })

  it('writes carry a key, refresh what they change, and a rule or TDS entry refreshes payroll too', async () => {
    const { client, calls } = stub()
    const actions = statutoryActions(createStatutoryApi(client), queries)
    await actions.changeRule('esi', { effectiveMonth: '2026-11', rule: RULES.esi!, note: null })
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', path: '/v1/payroll/statutory/rules/esi', body: { effectiveMonth: '2026-11' } })
    expect(calls.at(-1)!.key).toBeTruthy()
    expect(invalidated.at(-1)).toEqual(['payroll'])
    await actions.saveTds('staff-1', { month: '2026-10', amountPaise: 250_000 })
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', path: '/v1/payroll/statutory/tds/staff-1', body: { month: '2026-10', amountPaise: 250_000 } })
    expect(invalidated.at(-1)).toEqual(['payroll'])
    await actions.saveSettings({ tan: 'BLRA12345B', ptRegistration: null })
    expect(invalidated.at(-1)).toEqual(statutoryKeys.all)
  })

  it('an identifier goes to the server in the save and nowhere else; a revealed value is handed back, never cached', async () => {
    const { client, calls } = stub({ '/reveal': { staffId: 'staff-1', field: 'pan', value: 'ABCPS1234K' } })
    const actions = statutoryActions(createStatutoryApi(client), queries)
    await actions.saveIdentifiers('staff-1', { pan: 'ABCPS1234K', uan: null })
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', path: '/v1/payroll/statutory/identifiers/staff-1', body: { pan: 'ABCPS1234K', uan: null } })
    expect(await actions.revealIdentifier('staff-1', 'pan')).toBe('ABCPS1234K')
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/v1/payroll/statutory/identifiers/staff-1/reveal', body: { field: 'pan' } })
    expect(JSON.stringify(usePayrollCache.getState())).not.toContain('ABCPS1234K')
    expect(JSON.stringify(useSession.getState())).not.toContain('ABCPS1234K')
  })

  it('a file is saved under its own name: what it is, the school and the period', async () => {
    const { client, calls } = stub()
    const saved: string[] = []
    const save = vi.fn((_: Blob, name: string) => void saved.push(name))
    const actions = statutoryActions(createStatutoryApi(client), queries, save)
    expect(await actions.download({ kind: 'epf_ecr', runId: 'run-1' }, '2026-09')).toBe('epf-ecr-aarambh-2026-09.txt')
    expect(calls.at(-1)).toEqual({ method: 'FILE', path: '/v1/payroll/exports/statutory', body: { kind: 'epf_ecr', runId: 'run-1' } })
    await actions.download({ kind: 'tally', runId: 'run-1' }, '2026-09')
    await actions.download({ kind: 'form16', fy: '2026-27' }, null)
    // One person's Form 16 data is named with their employee id, not like the all-staff file.
    await actions.download({ kind: 'form16', fy: '2026-27', staffId: 'staff-1' }, null, 'APS-T-014')
    expect(saved).toEqual(['epf-ecr-aarambh-2026-09.txt', 'tally-payroll-aarambh-2026-09.xml', 'form-16-data-aarambh-2026-27.csv', 'form-16-data-aarambh-2026-27-APS-T-014.csv'])
  })
})

describe('a structure preview in an API session', () => {
  it('takes PF, ESI and professional tax by the rules the server sent with the setup', async () => {
    const support = DEFAULT_SALARY_TEMPLATES.find((t) => t.key === 'support')!
    const setup: ApiSalarySetup = {
      month: '2026-10',
      earliestEffectiveMonth: null,
      templates: [{ key: 'support', name: 'Support', description: '', basicMinPaise: 0, basicMaxPaise: 10_000_000, components: support.components, effectiveMonth: '2000-01', scheduled: [] }],
      staff: [],
      statutoryRules: RULES,
    }
    const { client } = stub({ '/structures': setup })
    expect(await loadSalarySetup(createPayrollApi(client))).toBe(true)
    // ₹12,000 basic: PF by the rule's 10% (not the template's 12%), ESI ₹147 (full pay ₹19,600), no PT (no slab in force).
    const preview = cachedSalaryPreview('support', 12_000)!
    expect(preview.deductions).toEqual([
      { name: 'Provident fund', amount: 1_200 },
      { name: 'ESI', amount: 147 },
    ])
  })
})
