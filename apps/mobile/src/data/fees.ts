// The parent's Fees tab: the selected child's fee account, the school's online-payment switch, and one receipt.
//
// - GET /v1/fees/accounts/:studentId (the ledger's reading: instalments, payments, concessions, credit),
//   GET /v1/fees/online/config and GET /v1/fees/receipts/:id, through the shared endpoint factory.
// - Every child-scoped key starts with childKey(childId), so one child's fees never show under another.
// - Amounts stay integer paise until they are printed (rupeesOfPaise: ₹6,20,000).
import { useQuery } from '@tanstack/react-query'
import type { ApiFeeAccount, ApiFeeAccountInstalment } from '@shared/fee-setup'
import { childKey } from './children'
import { feesApi } from './client'
import { useMe } from './me'

export const ONLINE_CONFIG_KEY = ['fees', 'online', 'config'] as const

export const feeAccountKey = (childId: string) => childKey(childId, 'fees', 'account')
export const receiptKey = (childId: string, receiptId: string) => childKey(childId, 'fees', 'receipt', receiptId)

const DAY_MS = 86_400_000
const IST_OFFSET_MS = 330 * 60_000

/** Today's date in India ("2026-12-05"), whatever the phone's time zone. */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
}

/** Whole days from `today` to `iso` (both "YYYY-MM-DD"); negative when it has passed. */
export function daysBetween(today: string, iso: string): number {
  return Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS)
}

/** The web's rule: bad when overdue, warn on the day and up to 7 days before, nothing further out. */
export type DuePill =
  { tone: 'bad'; kind: 'overdue' } | { tone: 'warn'; kind: 'today' } | { tone: 'warn'; kind: 'soon'; days: number }

export function duePill(dueDate: string, today: string): DuePill | null {
  const days = daysBetween(today, dueDate)
  if (days < 0) return { tone: 'bad', kind: 'overdue' }
  if (days === 0) return { tone: 'warn', kind: 'today' }
  if (days <= 7) return { tone: 'warn', kind: 'soon', days }
  return null
}

/** What is owed now: every due's remaining part (the server's own total for an order's ceiling). */
export function totalDuePaise(account: ApiFeeAccount): number {
  return account.instalments.reduce((sum, i) => sum + i.remainingPaise, 0)
}

/** The first due with something left on it (the account lists them oldest first). */
export function nextDue(account: ApiFeeAccount): ApiFeeAccountInstalment | null {
  return account.instalments.find((i) => i.remainingPaise > 0) ?? null
}

/** The share of the annual fee paid, 0–100. */
export function paidPercent(account: ApiFeeAccount): number {
  if (account.annualFeePaise <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((account.paidPaise / account.annualFeePaise) * 100)))
}

/** The school's day: /v1/me's `today` when the server sent it, else India's date now. */
export function useFeesToday(): string {
  const me = useMe()
  return me.data?.today ?? istToday()
}

export function useFeeAccount(childId: string | null) {
  return useQuery({
    queryKey: feeAccountKey(childId ?? ''),
    queryFn: () => feesApi.account(childId as string),
    enabled: !!childId,
  })
}

export function useOnlineConfig() {
  return useQuery({ queryKey: ONLINE_CONFIG_KEY, queryFn: () => feesApi.onlineConfig() })
}

export function useReceipt(childId: string | null, receiptId: string | null) {
  return useQuery({
    queryKey: receiptKey(childId ?? '', receiptId ?? ''),
    queryFn: () => feesApi.receipt(receiptId as string),
    enabled: !!childId && !!receiptId,
  })
}
