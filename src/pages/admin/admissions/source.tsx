// Where /admin/admissions reads and writes (native app Phase 4). A real school (useIsRealSchool) reads its leads from
// the API (src/data/admissions); the demo school and the dev switcher keep the mock store, as before. The tabs, the
// enquiry panel and the dialogs read `useAdmissions()` and keep the mock's selector and action names (getEnquiries,
// getEnquiry, isFollowUpOverdue, updateEnquiry, addEnquiryNote, addEnquiry), so the screens barely change.
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { LeadCreateInput } from '@shared/admissions-field'
import { COUNSELLOR_IDS, getEnquiries, getEnquiry, getStaff, isFollowUpOverdue, TODAY_ISO, type Enquiry } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { useCan } from '@/lib/permissions'
import { refreshSchoolStatus, useIsRealSchool, useSchoolStatus, useSchoolStatusError } from '@/lib/schoolStatus'
import { attendanceToday } from '@/data/attendance/today'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { useAdmissionsActions, useAssigneesQuery, useLeadsQuery } from '@/data/admissions/hooks'
import { followUpOverdue, leadPatchOf, leadToEnquiry, sourceToApi, type EnquiryPatch } from '@/data/admissions/view'

export { admissionsErrorText, type EnquiryPatch } from '@/data/admissions/view'

/** Someone a lead can be assigned to. `field`: they do field visits (the app). */
export interface Owner {
  id: string
  name: string
  field: boolean
  /** The mock's designation, for the select. */
  detail?: string
}

export interface NewEnquiry {
  childName: string
  classApplying: string
  guardianName: string
  /** 10 digits. */
  phone: string
  source: Enquiry['source']
  note?: string
  area?: string
  pinCode?: string
  /** Real schools: who owns it (empty: unassigned). */
  ownerId?: string
  /** One key per opening of the form. */
  idempotencyKey?: string
}

export interface AdmissionsView {
  /** A real school: leads from the API, Visits and Scoreboard, no Admit. */
  real: boolean
  /** Today for follow-ups: the real date in India for a real school, the mock's day otherwise. */
  today: string
  getEnquiries: () => Enquiry[]
  getEnquiry: (id: string) => Enquiry | undefined
  isFollowUpOverdue: (e: Enquiry) => boolean
  /** Who leads can go to: the API's assignees, or the mock's counsellors. */
  owners: Owner[]
  ownerName: (e: Enquiry) => string | null
  canAssign: boolean
  canVisits: boolean
  canScoreboard: boolean
  updateEnquiry: (id: string, patch: EnquiryPatch) => Promise<void>
  addEnquiryNote: (id: string, text: string) => Promise<void>
  addEnquiry: (input: NewEnquiry) => Promise<void>
  /** ownerId null: back to Unassigned. */
  assign: (ids: string[], ownerId: string | null) => Promise<void>
}

const Ctx = createContext<AdmissionsView | null>(null)

export function useAdmissions(): AdmissionsView {
  const view = useContext(Ctx)
  if (!view) throw new Error('useAdmissions outside <AdmissionsProvider>')
  return view
}

/**
 * The loader while a server session's school isn't known (review N1): loading while the status is on its way; if its
 * request failed, that error, with a Retry that loads the status again (it used to wait for a window focus).
 */
export function unknownSchoolLoader(statusError: unknown, retry: () => unknown = refreshSchoolStatus): Loader {
  if (statusError == null) return { status: 'pending', error: null, retry: () => undefined }
  return { status: 'error', error: statusError, retry: () => void retry() }
}

/** The page's loader: the leads (and who they can go to) for a real school, nothing for the mock. */
export function AdmissionsProvider({ children, render }: { children?: ReactNode; render?: (loader: Loader) => ReactNode }) {
  const real = useIsRealSchool()
  const canAssign = useCan('admissions.leads.assign')
  const canVisits = useCan('admissions.visits.view')
  const canScoreboard = useCan('admissions.scoreboard.view')
  const leads = useLeadsQuery(real)
  const assignees = useAssigneesQuery(real && canAssign)
  const actions = useAdmissionsActions()
  const store = useDataStore()
  // A server session whose school isn't known yet (no status, no school in the session) would read as the demo and
  // flash its enquiries: wait instead.
  const source = useSession((s) => s.source)
  const subdomain = useSession((s) => s.school?.subdomain)
  const status = useSchoolStatus()
  const unknown = source === 'server' && !status && !subdomain
  const statusError = useSchoolStatusError()

  const view = useMemo<AdmissionsView>(() => {
    if (!real) {
      const owners: Owner[] = COUNSELLOR_IDS.map((id) => ({ id, name: getStaff(id)?.name ?? id, field: false, detail: getStaff(id)?.designation }))
      return {
        real,
        today: TODAY_ISO,
        getEnquiries,
        getEnquiry,
        isFollowUpOverdue: (e) => isFollowUpOverdue(e),
        owners,
        ownerName: (e) => getStaff(e.counsellorId)?.name ?? null,
        canAssign: true,
        canVisits: false,
        canScoreboard: false,
        updateEnquiry: async (id, patch) => store.updateEnquiry(id, patch),
        addEnquiryNote: async (id, text) => store.addEnquiryNote(id, text),
        addEnquiry: async () => undefined, // The mock form builds its own enquiry (NewEnquiryPanel).
        assign: async (ids, ownerId) => {
          for (const id of ids) store.updateEnquiry(id, { counsellorId: ownerId ?? '' })
        },
      }
    }
    const today = attendanceToday()
    const all = (leads.data ?? []).map(leadToEnquiry)
    const byId = new Map(all.map((e) => [e.id, e]))
    const owners: Owner[] = (assignees.data ?? []).map((a) => ({ id: a.id, name: a.name, field: a.field }))
    return {
      real,
      today,
      getEnquiries: () => all,
      getEnquiry: (id) => byId.get(id),
      isFollowUpOverdue: (e) => followUpOverdue(e, today),
      owners,
      ownerName: (e) => e.lead?.ownerName ?? null,
      canAssign,
      canVisits,
      canScoreboard,
      updateEnquiry: async (id, patch) => {
        const body = leadPatchOf(patch)
        if (Object.keys(body).length) await actions.updateLead(id, body)
      },
      addEnquiryNote: async (id, text) => {
        await actions.addNote(id, text)
      },
      addEnquiry: async (input) => {
        const body: LeadCreateInput = {
          childName: input.childName,
          classApplying: input.classApplying,
          parentName: input.guardianName,
          phone: `+91${input.phone}`,
          source: sourceToApi(input.source),
          area: input.area,
          pinCode: input.pinCode,
          note: input.note,
          ...(input.ownerId ? { ownerId: input.ownerId } : {}),
        }
        await actions.createLead(body, input.idempotencyKey)
      },
      assign: async (ids, ownerId) => {
        await actions.assign(ids, ownerId)
      },
    }
  }, [real, leads.data, assignees.data, canAssign, canVisits, canScoreboard, actions, store])

  const loader: Loader = unknown
    ? unknownSchoolLoader(statusError)
    : real
      ? combineLoaders(fromQuery(leads), canAssign ? fromQuery(assignees) : READY)
      : READY
  return <Ctx.Provider value={view}>{render ? render(loader) : children}</Ctx.Provider>
}
