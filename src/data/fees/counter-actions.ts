// The counter's store actions as API mutations (Prompt 17). Same names as the mock store's (collectAtCounter,
// closeDay), but async; plus cancelReceipt and recordDeposit, which only an API session has (the mock never cancelled
// a receipt or matched a deposit), and Prompt 18's requestRefund and decideRefund (API sessions only). In an API session each one writes through the API, puts the answer in the fees
// cache and refreshes the fee queries; in a mock session the first two run the store action, as before.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { CounterMode } from '@shared/fee-counter'
import type { RefundMode } from '@shared/fee-concessions'
import type { DayClosing, Payment, PaymentMode } from '@/mock/types'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { useDataStore } from '@/store/data'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { apiIdOf } from '@/data/people/read'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { feesApi, type FeesApi } from './api'
import { counterKeys } from './counter-loaders'
import { cachedDayClosing, receiptPaymentOf } from './counter-read'
import { feesKeys, loadCache } from './loaders'
import { toPaise } from './normalize'

export interface CollectInput {
  studentId: string
  /** Rupees, as the form takes them. */
  amount: number
  mode: PaymentMode
  reference?: string
  bank?: string
  remarks?: string
  /** The cashier's staff id (the mock records it; the API knows who is signed in). */
  collectedBy: string
  /** The guardian who paid (API sessions, Prompt 18): one of the student's guardians, by the API's id. */
  payerGuardianId?: string
}

export interface RefundInput {
  /** Rupees. */
  amount: number
  mode: RefundMode
  reference?: string
  reason: string
}

export interface CounterActions {
  /**
   * Collects at the counter and returns the receipt as a payment (undefined when the mock had nothing to collect).
   * `idempotencyKey`: one per opening of the form, so a retried submit never takes the money twice.
   */
  collectAtCounter: (input: CollectInput, idempotencyKey?: string) => Promise<Payment | undefined>
  /** Closes today's counter; undefined when it was already closed (mock). */
  closeDay: (by: string) => Promise<DayClosing | undefined>
  /** Cancels a receipt with a reason (API sessions; needs Finance approve). */
  cancelReceipt: (receiptId: string, reason: string, idempotencyKey?: string) => Promise<Payment>
  /** Matches a bank deposit to a closing (API sessions). */
  recordDeposit: (
    closingId: string,
    input: { depositedOn: string; amount: number; reference: string; note?: string },
    idempotencyKey?: string,
  ) => Promise<void>
  /** Asks for a refund against a receipt (API sessions; Finance edit). It waits for approval. */
  requestRefund: (receiptId: string, input: RefundInput, idempotencyKey?: string) => Promise<Payment>
  /** Approves or rejects a refund (API sessions; Finance approve). Approving writes it to the ledger. */
  decideRefund: (
    receiptId: string,
    refundId: string,
    decision: 'approved' | 'rejected',
    idempotencyKey?: string,
  ) => Promise<Payment>
}

class CounterUnavailableError extends Error {
  override name = 'CounterUnavailableError'
}

function mockActions(): CounterActions {
  const store = () => useDataStore.getState()
  const unavailable = async (): Promise<never> => {
    throw new CounterUnavailableError('Sign in to the school to do this.')
  }
  return {
    collectAtCounter: async (input) => store().collectAtCounter(input),
    closeDay: async (by) => store().closeDay(by),
    cancelReceipt: unavailable,
    recordDeposit: unavailable,
    requestRefund: unavailable,
    decideRefund: unavailable,
  }
}

export function apiActions(api: FeesApi = feesApi, client: QueryClient = appQueryClient): CounterActions {
  const refresh = () => client.invalidateQueries({ queryKey: feesKeys.all })
  return {
    collectAtCounter: async (input, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      const studentId = apiIdOf(input.studentId)
      if (!studentId) throw new NotOnSchoolOsError("This student isn't on School OS. Reload the page and try again.")
      const body = {
        studentId,
        amountPaise: toPaise(input.amount),
        mode: input.mode as CounterMode,
        ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
        ...(input.bank?.trim() ? { bank: input.bank.trim() } : {}),
        ...(input.remarks?.trim() ? { remarks: input.remarks.trim() } : {}),
        ...(input.payerGuardianId ? { payerGuardianId: input.payerGuardianId } : {}),
      }
      const receipt = await api.collect(body, idempotencyKey).catch(async (error: unknown) => {
        // Someone closed the day meanwhile: show the counter closed.
        if (error instanceof ApiError && error.code === 'counter_closed') {
          await client.invalidateQueries({ queryKey: counterKeys.dayEnd })
        }
        throw error
      })
      live().putReceipt(receipt)
      await Promise.all([
        client.invalidateQueries({ queryKey: counterKeys.account(input.studentId) }),
        client.invalidateQueries({ queryKey: counterKeys.dayEnd }),
        // Prompt 20: the fee tiles, the defaulters and the reports move with every collection.
        client.invalidateQueries({ queryKey: feesKeys.reports }),
      ])
      return receiptPaymentOf(receipt)
    },
    closeDay: async () => {
      const live = loadCache()
      const day = await api.closeDay(newIdempotencyKey())
      live().putDayEnd(day)
      await refresh()
      return cachedDayClosing()
    },
    cancelReceipt: async (receiptId, reason, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      const receipt = await api.cancelReceipt(receiptId, { reason: reason.trim() }, idempotencyKey)
      live().putReceipt(receipt)
      await refresh()
      return receiptPaymentOf(receipt)
    },
    recordDeposit: async (closingId, input, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      const closing = await api.recordDeposit(
        closingId,
        {
          depositedOn: input.depositedOn,
          amountPaise: toPaise(input.amount),
          reference: input.reference.trim(),
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        },
        idempotencyKey,
      )
      live().putClosing(closing)
      await refresh()
    },
    requestRefund: async (receiptId, input, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      await api.requestRefund(
        {
          receiptId,
          amountPaise: toPaise(input.amount),
          mode: input.mode,
          ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
          reason: input.reason.trim(),
        },
        idempotencyKey,
      )
      const receipt = await api.receipt(receiptId)
      live().putReceipt(receipt)
      await refresh()
      return receiptPaymentOf(receipt)
    },
    decideRefund: async (receiptId, refundId, decision, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      await api.decideRefund(refundId, { decision }, idempotencyKey)
      const receipt = await api.receipt(receiptId)
      live().putReceipt(receipt)
      await refresh()
      return receiptPaymentOf(receipt)
    },
  }
}

export function counterActions(source: DataSource): CounterActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The counter's actions for the current session's data source. */
export function useCounterActions(): CounterActions {
  const source = useDataSource()
  return useMemo(() => counterActions(source), [source])
}
