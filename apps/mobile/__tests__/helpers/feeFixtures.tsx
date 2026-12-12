// Fixtures and a render helper for the Fees tab tests (fees.test.tsx, pay.test.tsx).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react-native'
import type { ReactElement } from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { ApiFeeAccount, ApiFeeAccountInstalment } from '@shared/fee-setup'
import type { ApiOnlineOrder, OnlinePayConfig } from '@shared/fee-online'
import type { ApiReceipt } from '@shared/fee-counter'
import { RoleProvider, ToastProvider } from '../../src/ui'
import type { fakeServer } from './fakeServer'

export const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
export const TODAY = '2026-12-05'

export function me(
  children: { id: string; admissionNo: string; name: string }[] = [
    { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' },
  ],
) {
  return {
    user: { id: 'u1', name: 'Suresh Sharma', phone: null, email: null },
    school: AARAMBH,
    roles: [{ role: 'parent', scope: 'own_children' }],
    activeRole: 'parent',
    staff: null,
    children,
    permissions: {},
    session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
    today: TODAY,
  }
}

export function instalment(
  over: Partial<ApiFeeAccountInstalment> & { name: string; dueDate: string },
): ApiFeeAccountInstalment {
  return {
    kind: 'instalment',
    seq: 1,
    amountPaise: 2_000_000,
    paidPaise: 0,
    remainingPaise: 2_000_000,
    status: 'due',
    paidOn: null,
    receiptNo: null,
    paidBy: [],
    ...over,
  }
}

export function account(over: Partial<ApiFeeAccount> = {}): ApiFeeAccount {
  return {
    id: 'fa1',
    studentId: 'c1',
    year: { id: 'y1', label: '2026-27' },
    className: '10',
    structureVersion: 1,
    heads: [
      { name: 'Tuition', category: 'tuition', amountPaise: 4_000_000, frequency: 'annual' },
    ] as ApiFeeAccount['heads'],
    concessions: [],
    annualFeePaise: 6_000_000,
    openingBalancePaise: 0,
    paidPaise: 4_000_000,
    advancePaise: 0,
    lateFeePaise: 0,
    refundedPaise: 0,
    balancePaise: 2_000_000,
    instalments: [
      instalment({
        seq: 1,
        name: 'Term 1',
        dueDate: '2026-06-10',
        paidPaise: 2_000_000,
        remainingPaise: 0,
        status: 'paid',
        paidOn: '2026-06-10',
        receiptNo: 'AY26-0001',
      }),
      instalment({
        seq: 2,
        name: 'Term 2',
        dueDate: '2026-07-10',
        paidPaise: 2_000_000,
        remainingPaise: 0,
        status: 'paid',
        paidOn: '2026-07-10',
        receiptNo: 'AY26-0002',
      }),
      instalment({ seq: 3, name: 'Term 3', dueDate: '2026-12-08' }),
    ],
    ledger: [],
    payments: [
      {
        id: 'r2',
        kind: 'receipt',
        receiptNo: 'AY26-0002',
        date: '2026-07-10',
        time: '11:05',
        amountPaise: 2_000_000,
        mode: 'cash',
        head: 'Term 2',
        status: 'issued',
        collectedByName: 'Shalini Kamath',
        reference: null,
        remarks: null,
        payerName: null,
        refundedPaise: 0,
      },
    ],
    guardians: [],
    payers: [],
    ...over,
  }
}

export const RAZORPAY_CONFIG: OnlinePayConfig = { enabled: true, provider: 'razorpay', mode: 'live' }
export const SIM_CONFIG: OnlinePayConfig = { enabled: true, provider: 'simulated', mode: 'test' }

export function order(status: ApiOnlineOrder['status'], over: Partial<ApiOnlineOrder> = {}): ApiOnlineOrder {
  return {
    id: 'o1',
    studentId: 'c1',
    amountPaise: 2_000_000,
    status,
    provider: 'razorpay',
    mode: 'live',
    createdAt: '2026-12-05T05:00:00Z',
    receiptId: status === 'paid' ? 'r3' : null,
    receiptNo: status === 'paid' ? 'AY26-0336' : null,
    ...over,
  }
}

export function receipt(over: Partial<ApiReceipt> = {}): ApiReceipt {
  return {
    id: 'r2',
    receiptNo: 'AY26-0002',
    financialYear: '2026-27',
    issuedOn: '2026-07-10',
    issuedAt: '2026-07-10T05:35:00Z',
    student: {
      id: 'c1',
      name: 'Rahul Sharma',
      admissionNo: 'APS-1',
      sectionLabel: '10-A',
      rollNo: 12,
      guardianName: 'Suresh Sharma',
    },
    amountPaise: 2_000_000,
    mode: 'cash',
    channel: 'counter',
    reference: null,
    bank: null,
    remarks: null,
    collectedByName: 'Shalini Kamath',
    payerName: null,
    head: 'Term 2',
    lines: [{ label: 'Term 2', amountPaise: 2_000_000 }],
    balanceAfterPaise: 2_000_000,
    refundedPaise: 0,
    refunds: [],
    status: 'issued',
    cancellation: null,
    instrumentStatus: null,
    ...over,
  }
}

/** /v1/me, /v1/students and the fee account for one child. */
export function serveParent(
  server: ReturnType<typeof fakeServer>,
  acc: ApiFeeAccount = account(),
  config: OnlinePayConfig = RAZORPAY_CONFIG,
) {
  server.on('GET', '/v1/me', () => ({ status: 200, body: me() }))
  server.on('GET', '/v1/students', () => ({ status: 200, body: { items: [], total: 0, page: 1, limit: 100 } }))
  server.on('GET', `/v1/fees/accounts/${acc.studentId}`, () => ({ status: 200, body: acc }))
  server.on('GET', '/v1/fees/online/config', () => ({ status: 200, body: config }))
}

export async function renderScreen(ui: ReactElement) {
  // gcTime Infinity: no garbage-collection timer is left running after the test.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const result = await render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <QueryClientProvider client={client}>
        <RoleProvider role="parent">
          <ToastProvider>{ui}</ToastProvider>
        </RoleProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  )
  return { client, result }
}
