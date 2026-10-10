// Online fee payment through the school's gateway (Prompt 19; the contract is shared/fee-online.ts): the parent's Pay
// dialog (the config, an order, its status), the office's "Online payments" card on Day-end (reconciliation and
// mismatches) and Settings → Integrations (the gateway's account). API sessions only: in a mock session nothing is
// fetched, the Pay dialog keeps the mock's flow and these actions refuse.
//
// The one rule every caller keeps: a payment is paid when the server says the order is `paid`, never because the
// browser came back from the checkout. returnFromCheckout only tells the server the browser is back.
import { useMemo } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import type {
  ApiGatewayAccount,
  ApiGatewaySettings,
  ApiGatewayTest,
  ApiOnlineOrder,
  ApiOnlineOrderCreated,
  ApiReconciliation,
  ApiReconciliationRun,
  OnlinePayConfig,
  ResolveMismatchResult,
  SaveGatewayBody,
} from '@shared/fee-online'
import type { PaymentMode as GatewayMode } from '@shared/uat'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { useFeesCache } from '@/store/feesCache'
import { usePeopleCache } from '@/store/peopleCache'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { StaleLoadError } from '@/data/people/loaders'
import { apiIdOf } from '@/data/people/read'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { feesApi, type FeesApi } from './api'
import { counterKeys } from './counter-loaders'
import { studentAppId } from './counter-read'
import { feesKeys, loadCache } from './loaders'
import { toPaise } from './normalize'

export const onlineKeys = {
  config: [...feesKeys.all, 'online', 'config'] as const,
  reconciliation: [...feesKeys.all, 'online', 'reconciliation'] as const,
  gateway: [...feesKeys.all, 'online', 'gateway'] as const,
  /** Every student's account query (a reconciliation may post to any of them). */
  accounts: [...feesKeys.all, 'account'] as const,
}

const isForbidden = (error: unknown) => error instanceof ApiError && error.status === 403

// ── Loaders ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether the school takes online payments now. */
export async function loadOnlinePayConfig(api: FeesApi = feesApi): Promise<OnlinePayConfig> {
  const cache = loadCache()
  const config = await api.onlineConfig()
  cache().putOnlineConfig(config)
  return config
}

/**
 * The office's reconciliation: open mismatches and the latest runs. A role without Finance view (403) loads as
 * nothing, so the card simply isn't shown.
 */
export async function loadReconciliation(api: FeesApi = feesApi): Promise<boolean> {
  const cache = loadCache()
  try {
    cache().putReconciliation(await api.reconciliation())
    return true
  } catch (error) {
    if (isForbidden(error)) return false
    throw error
  }
}

/** The gateway's accounts as Settings shows them; a role that may not see them (403) loads as nothing. */
export async function loadGatewaySettings(api: FeesApi = feesApi): Promise<boolean> {
  const cache = loadCache()
  try {
    cache().putGatewaySettings(await api.gatewaySettings())
    return true
  } catch (error) {
    if (isForbidden(error)) return false
    throw error
  }
}

/**
 * The parent's Pay dialog: the school's online payment config, without holding the page. Undefined until it has
 * loaded, and always in a mock session (the mock dialog keeps its own flow).
 */
export function useOnlinePayConfig(): OnlinePayConfig | undefined {
  const source = useDataSource()
  useQuery({ queryKey: onlineKeys.config, queryFn: () => loadOnlinePayConfig(), enabled: source === 'api' })
  const config = useFeesCache((s) => s.onlineConfig)
  return source === 'api' ? (config ?? undefined) : undefined
}

export interface SideLoad<T> {
  data: T | undefined
  /** The first load is still running. */
  loading: boolean
  /** The load failed (not a refusal: a role that may not see it gets `data` undefined and no error). */
  failed: boolean
}

/** Day-end's "Online payments" card, beside the tab's own loader (it never holds the tab). */
export function useReconciliationLoader(): SideLoad<ApiReconciliation> {
  const source = useDataSource()
  const query = useQuery({ queryKey: onlineKeys.reconciliation, queryFn: () => loadReconciliation(), enabled: source === 'api' })
  const data = useFeesCache((s) => s.reconciliation)
  if (source !== 'api') return { data: undefined, loading: false, failed: false }
  return { data: data ?? undefined, loading: query.isPending, failed: query.isError && !data }
}

/** Settings → Integrations: the payment gateway card, for a role that may see it (`enabled`). */
export function useGatewaySettingsLoader(enabled: boolean): SideLoad<ApiGatewaySettings> {
  const source = useDataSource()
  const on = source === 'api' && enabled
  const query = useQuery({ queryKey: onlineKeys.gateway, queryFn: () => loadGatewaySettings(), enabled: on })
  const data = useFeesCache((s) => s.gatewaySettings)
  if (!on) return { data: undefined, loading: false, failed: false }
  return { data: data ?? undefined, loading: query.isPending, failed: query.isError && !data }
}

// ── Actions ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface OnlinePayActions {
  /** The school's config, fetched if it hasn't been yet (the dialog asks before it makes an order). */
  onlineConfig: () => Promise<OnlinePayConfig>
  /**
   * Makes an order for a child (the app's id) and an amount in rupees. `idempotencyKey`: one per attempt, so a retried
   * submit never makes two orders.
   */
  startOnlinePayment: (studentAppId: string, amountRupees: number, idempotencyKey?: string) => Promise<ApiOnlineOrderCreated>
  /** The order's status as the server has it. Once `paid`, its receipt is in the cache and the account is refreshed. */
  checkOrder: (orderId: string) => Promise<ApiOnlineOrder>
  /** Tells the server the browser came back from the checkout. It never records a payment. */
  returnFromCheckout: (orderId: string, providerPaymentId: string, signature: string) => Promise<ApiOnlineOrder>
  /** Refreshes a child's account (the dialog closed while the bank's confirmation was still on its way). */
  refreshAccount: (studentAppId: string) => Promise<void>
}

export interface GatewayOfficeActions {
  /** Reconciles with the gateway now (Finance edit). */
  reconcileNow: (idempotencyKey?: string) => Promise<ApiReconciliationRun>
  /** Posts a held payment to the account, or dismisses a mismatch, with a note (Finance approve). */
  resolveMismatch: (id: string, action: 'post' | 'dismiss', note: string, idempotencyKey?: string) => Promise<ResolveMismatchResult>
  /** Connects or changes a mode's gateway account (the admin). Secrets go out only when typed; none comes back. */
  saveGateway: (mode: GatewayMode, body: SaveGatewayBody, idempotencyKey?: string) => Promise<ApiGatewayAccount>
  /** "Test connection" for a mode's account. */
  testGateway: (mode: GatewayMode) => Promise<ApiGatewayTest>
}

/** How often, and how far apart, the browser's return is told to the server before giving up. */
export const RETURN_ATTEMPTS = 3
export const RETURN_RETRY_MS = 800

class OnlineUnavailableError extends Error {
  override name = 'OnlineUnavailableError'
}

const unavailable = async (): Promise<never> => {
  throw new OnlineUnavailableError('Sign in to the school to do this.')
}

function mockPayActions(): OnlinePayActions {
  return {
    onlineConfig: unavailable,
    startOnlinePayment: unavailable,
    checkOrder: unavailable,
    returnFromCheckout: unavailable,
    refreshAccount: async () => undefined,
  }
}

function mockOfficeActions(): GatewayOfficeActions {
  return { reconcileNow: unavailable, resolveMismatch: unavailable, saveGateway: unavailable, testGateway: unavailable }
}

export function apiOnlinePayActions(api: FeesApi = feesApi, client: QueryClient = appQueryClient): OnlinePayActions {
  // Orders whose receipt is already in the cache: the dialog polls, and a paid order is settled once.
  const settled = new Set<string>()

  /**
   * A paid order: its receipt into the cache, and the child's account read again (the instalment shows as paid). The
   * order is paid whether or not its receipt could be read just now: a failed read is tried again at the next call.
   */
  async function settle(order: ApiOnlineOrder): Promise<ApiOnlineOrder> {
    if (order.status !== 'paid' || !order.receiptId || settled.has(order.id)) return order
    const live = loadCache()
    let appId = usePeopleCache.getState().appId[order.studentId] ?? order.studentId
    try {
      const receipt = await api.receipt(order.receiptId)
      live().putReceipt(receipt)
      settled.add(order.id)
      appId = studentAppId(receipt.student.id, receipt.student.admissionNo)
    } catch (error) {
      if (error instanceof StaleLoadError) throw error
    }
    await client.invalidateQueries({ queryKey: counterKeys.account(appId) })
    return order
  }

  return {
    onlineConfig: () => client.fetchQuery({ queryKey: onlineKeys.config, queryFn: () => loadOnlinePayConfig(api) }),
    startOnlinePayment: async (studentId, amountRupees, idempotencyKey = newIdempotencyKey()) => {
      const apiId = apiIdOf(studentId)
      if (!apiId) throw new NotOnSchoolOsError("This student isn't on School OS. Reload the page and try again.")
      return api.createOrder({ studentId: apiId, amountPaise: toPaise(amountRupees) }, idempotencyKey)
    },
    checkOrder: async (orderId) => settle(await api.order(orderId)),
    // Telling the server twice is harmless, and not telling it lets a failed first attempt read as the order's end:
    // a call that got no answer (offline, 5xx, 429) is tried again, a moment apart.
    returnFromCheckout: async (orderId, providerPaymentId, signature) => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await settle(await api.orderReturn(orderId, { providerPaymentId, signature }))
        } catch (error) {
          const final = error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429
          if (final || attempt >= RETURN_ATTEMPTS) throw error
          await new Promise((resolve) => setTimeout(resolve, RETURN_RETRY_MS * attempt))
        }
      }
    },
    refreshAccount: (studentId) => client.invalidateQueries({ queryKey: counterKeys.account(studentId) }),
  }
}

export function apiGatewayOfficeActions(api: FeesApi = feesApi, client: QueryClient = appQueryClient): GatewayOfficeActions {
  return {
    reconcileNow: async (idempotencyKey = newIdempotencyKey()) => {
      const run = await api.reconcile(idempotencyKey)
      // A run may have recorded payments on any account: the card, the day and every loaded account follow the server.
      await Promise.all([
        client.invalidateQueries({ queryKey: onlineKeys.reconciliation }),
        client.invalidateQueries({ queryKey: counterKeys.dayEnd }),
        client.invalidateQueries({ queryKey: onlineKeys.accounts }),
      ])
      return run
    },
    resolveMismatch: async (id, action, note, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      const result = await api.resolveMismatch(id, { action, note: note.trim() }, idempotencyKey)
      if (result.receipt) live().putReceipt(result.receipt)
      const { student } = result.mismatch
      await Promise.all([
        client.invalidateQueries({ queryKey: onlineKeys.reconciliation }),
        client.invalidateQueries({ queryKey: counterKeys.dayEnd }),
        client.invalidateQueries({ queryKey: counterKeys.account(studentAppId(student.id, student.admissionNo)) }),
      ])
      return result
    },
    saveGateway: async (mode, body, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      const account = await api.saveGateway(mode, body, idempotencyKey)
      live().putGatewayAccount(account)
      // Whether the school takes online payments may have changed with it.
      await Promise.all([
        client.invalidateQueries({ queryKey: onlineKeys.gateway }),
        client.invalidateQueries({ queryKey: onlineKeys.config }),
        client.invalidateQueries({ queryKey: onlineKeys.reconciliation }),
      ])
      return account
    },
    testGateway: async (mode) => {
      const live = loadCache()
      const result = await api.testGateway(mode)
      live().putGatewayAccount(result.account)
      return result
    },
  }
}

export function onlinePayActions(source: DataSource): OnlinePayActions {
  return source === 'api' ? apiOnlinePayActions() : mockPayActions()
}

export function gatewayOfficeActions(source: DataSource): GatewayOfficeActions {
  return source === 'api' ? apiGatewayOfficeActions() : mockOfficeActions()
}

/** The Pay dialog's actions for the current session's data source. */
export function useOnlinePayActions(): OnlinePayActions {
  const source = useDataSource()
  return useMemo(() => onlinePayActions(source), [source])
}

/** The office's online payment actions (Day-end's card, Settings → Integrations). */
export function useGatewayOfficeActions(): GatewayOfficeActions {
  const source = useDataSource()
  return useMemo(() => gatewayOfficeActions(source), [source])
}
