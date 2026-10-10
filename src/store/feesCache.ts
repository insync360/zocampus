// The client cache for fees from the API (Prompts 16–20, docs/backend/ui-migration-pattern.md). Loaders
// (src/data/fees/loaders.ts, counter-loaders.ts) fetch through TanStack Query and write here; the '@/mock' fee selectors
// read it in a real (API) session. A dev-switcher session never touches it. It keeps the API's answers as they came
// (paise, API ids); src/data/fees/read.ts and counter-read.ts turn them into the app's shapes (rupees, the app's ids).
import { create } from 'zustand'
import type { ApiClassFees, ApiFeeAccount, ApiFeeSetup, ApiInstalmentPlan, ApiRouteFee } from '@shared/fee-setup'
import type { ApiDayClosing, ApiDayEnd, ApiReceipt } from '@shared/fee-counter'
import type { ApiConcessionRequest, ApiConcessionRule, ApiConcessions } from '@shared/fee-concessions'
import type {
  ApiCheque,
  ApiCollectionReport,
  ApiDefaulter,
  ApiDefaultersPage,
  ApiFeeSummary,
  ApiOutstandingReport,
} from '@shared/fee-reports'
import type { ApiGatewayAccount, ApiGatewaySettings, ApiReconciliation, OnlinePayConfig } from '@shared/fee-online'

export interface FeesCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  /** The current year's setup, once loaded. */
  setup: ApiFeeSetup | null
  /** An instalment plan set for a class that has no structure yet (saved with its first head), by class id. */
  draftPlans: Record<string, ApiInstalmentPlan[]>
  /** Prompt 17: fee accounts read from the ledger, by the student's app id. */
  accounts: Record<string, ApiFeeAccount>
  /** Receipts opened or issued this session, by id. */
  receipts: Record<string, ApiReceipt>
  /** The counter's day (today's receipts and totals, its closing). */
  dayEnd: ApiDayEnd | null
  /** Past closings, newest first. */
  closings: ApiDayClosing[] | null
  /** Prompt 18: the Concessions tab (rules, requests, register), once loaded. */
  concessions: ApiConcessions | null
  /** Prompt 20: the dashboards' fee tiles and daily series, once loaded. */
  summary: ApiFeeSummary | null
  /** The whole defaulters list (every page) with its totals, as of the server's day. */
  defaulters: { today: string; items: ApiDefaulter[]; totals: ApiDefaultersPage['totals'] } | null
  /** Fees → Reports: this year's collections, what each section owes, and the cheque register. */
  collections: ApiCollectionReport | null
  outstanding: ApiOutstandingReport | null
  cheques: ApiCheque[] | null
  /** The register holds more cheques than the report returns (the newest are shown). */
  chequesTruncated: boolean
  /** Loads this role may not make (403: Finance view or the fee_dues rule is off for it): shown as "not shown", never as zero. */
  refused: { summary: boolean; defaulters: boolean; outstanding: boolean }
  /** Prompt 19: whether the school takes online payments now (the parent's Pay dialog). */
  onlineConfig: OnlinePayConfig | null
  /** The office's "Online payments" card: mismatches and the latest reconciliation runs. */
  reconciliation: ApiReconciliation | null
  /** Settings → Integrations: the gateway accounts as the API shows them (masked key id; never a secret). */
  gatewaySettings: ApiGatewaySettings | null

  ingestSetup: (setup: ApiFeeSetup) => void
  /** One class after a structure save (its new version). */
  putClass: (cls: ApiClassFees) => void
  /** One route after its fee was saved. */
  putRoute: (route: ApiRouteFee) => void
  setDraftPlan: (classId: string, plan: ApiInstalmentPlan[]) => void
  putAccount: (studentAppId: string, account: ApiFeeAccount) => void
  putReceipt: (receipt: ApiReceipt) => void
  putDayEnd: (day: ApiDayEnd) => void
  putClosings: (closings: ApiDayClosing[]) => void
  /** One closing after a deposit was matched to it. */
  putClosing: (closing: ApiDayClosing) => void
  putConcessions: (concessions: ApiConcessions) => void
  /** A request after it was decided (the register follows on the next load). */
  putConcessionRequest: (request: ApiConcessionRequest) => void
  /** A rule after its switch. */
  putConcessionRule: (rule: ApiConcessionRule) => void
  putSummary: (summary: ApiFeeSummary) => void
  putDefaulters: (list: NonNullable<FeesCacheState['defaulters']>) => void
  putCollections: (report: ApiCollectionReport) => void
  putOutstanding: (report: ApiOutstandingReport) => void
  putCheques: (cheques: ApiCheque[], truncated?: boolean) => void
  setRefused: (what: keyof FeesCacheState['refused'], refused: boolean) => void
  putOnlineConfig: (config: OnlinePayConfig) => void
  putReconciliation: (reconciliation: ApiReconciliation) => void
  putGatewaySettings: (settings: ApiGatewaySettings) => void
  /** One mode's account after a save or a test. */
  putGatewayAccount: (account: ApiGatewayAccount) => void
  reset: () => void
}

const EMPTY = {
  setup: null,
  draftPlans: {},
  accounts: {},
  receipts: {},
  dayEnd: null,
  closings: null,
  concessions: null,
  summary: null,
  defaulters: null,
  collections: null,
  outstanding: null,
  cheques: null,
  chequesTruncated: false,
  refused: { summary: false, defaulters: false, outstanding: false },
  onlineConfig: null,
  reconciliation: null,
  gatewaySettings: null,
}

export const useFeesCache = create<FeesCacheState>()((set) => ({
  generation: 0,
  ...EMPTY,
  ingestSetup: (setup) => set({ setup }),
  putClass: (cls) =>
    set((s) => (s.setup ? { setup: { ...s.setup, classes: s.setup.classes.map((c) => (c.classId === cls.classId ? cls : c)) } } : {})),
  putRoute: (route) =>
    set((s) => (s.setup ? { setup: { ...s.setup, routeFees: s.setup.routeFees.map((r) => (r.id === route.id ? route : r)) } } : {})),
  setDraftPlan: (classId, plan) => set((s) => ({ draftPlans: { ...s.draftPlans, [classId]: plan } })),
  putAccount: (studentAppId, account) => set((s) => ({ accounts: { ...s.accounts, [studentAppId]: account } })),
  putReceipt: (receipt) =>
    set((s) => ({
      receipts: { ...s.receipts, [receipt.id]: receipt },
      // The day's list shows the newest state of a receipt it has (a cancellation).
      dayEnd: s.dayEnd && s.dayEnd.receipts.some((r) => r.id === receipt.id)
        ? { ...s.dayEnd, receipts: s.dayEnd.receipts.map((r) => (r.id === receipt.id ? receipt : r)) }
        : s.dayEnd,
    })),
  putDayEnd: (dayEnd) =>
    set((s) => ({ dayEnd, receipts: { ...s.receipts, ...Object.fromEntries(dayEnd.receipts.map((r) => [r.id, r])) } })),
  putClosings: (closings) => set({ closings }),
  putClosing: (closing) =>
    set((s) => ({
      closings: s.closings?.map((c) => (c.id === closing.id ? closing : c)) ?? null,
      dayEnd: s.dayEnd?.closing?.id === closing.id ? { ...s.dayEnd, closing } : s.dayEnd,
    })),
  putConcessions: (concessions) => set({ concessions }),
  putConcessionRequest: (request) =>
    set((s) =>
      s.concessions
        ? { concessions: { ...s.concessions, requests: s.concessions.requests.map((r) => (r.id === request.id ? request : r)) } }
        : {},
    ),
  putConcessionRule: (rule) =>
    set((s) =>
      s.concessions ? { concessions: { ...s.concessions, rules: s.concessions.rules.map((r) => (r.key === rule.key ? rule : r)) } } : {},
    ),
  putSummary: (summary) => set({ summary }),
  putDefaulters: (defaulters) => set({ defaulters }),
  putCollections: (collections) => set({ collections }),
  putOutstanding: (outstanding) => set({ outstanding }),
  putCheques: (cheques, truncated = false) => set({ cheques, chequesTruncated: truncated }),
  setRefused: (what, refused) => set((s) => ({ refused: { ...s.refused, [what]: refused } })),
  putOnlineConfig: (onlineConfig) => set({ onlineConfig }),
  putReconciliation: (reconciliation) => set({ reconciliation }),
  putGatewaySettings: (gatewaySettings) => set({ gatewaySettings }),
  putGatewayAccount: (account) =>
    set((s) => (s.gatewaySettings ? { gatewaySettings: { ...s.gatewaySettings, [account.mode]: account } } : {})),
  reset: () => set((s) => ({ generation: s.generation + 1, ...EMPTY })),
}))
