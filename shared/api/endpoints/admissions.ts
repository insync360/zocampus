// Admissions field visits (native app Phase 4): the web and the app call /v1/admissions through this factory. The
// contract is shared/admissions-field.ts; the server is server/src/routes/admissions.ts. Writes carry an
// Idempotency-Key (a visit's is its outbox item's id). A visit photo goes to its upload ticket through
// shared/api/upload.ts putUpload, then the visit names the ticket's uploadId.
import type {
  ApiLead,
  ApiLeadReadOnly,
  ApiVisit,
  AssignInput,
  AssignResult,
  Assignee,
  LeadCreateInput,
  LeadListQuery,
  LeadNoteInput,
  LeadPage,
  LeadPatchInput,
  ScoreboardQuery,
  ScoreRow,
  StaffFieldInput,
  StaffFieldResult,
  VisitInput,
  VisitListQuery,
  VisitPhotoLink,
  VisitResult,
  VisitUploadRequest,
  VisitUploadTicket,
} from '../../admissions-field'
import type { Query } from '../client'
import type { EndpointClient } from './client'

const BASE = '/v1/admissions'
const enc = encodeURIComponent

/** The list query on the wire: booleans as 1, nothing for what is unset. */
function leadQuery(q: LeadListQuery): Query {
  const out: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '' || v === false) continue
    out[k] = v === true ? 1 : (v as string | number)
  }
  return out as Query
}

export function createAdmissionsApi(client: EndpointClient) {
  return {
    /** One page of leads, newest first; pass `nextCursor` back as `cursor`. */
    leads: (query: LeadListQuery = {}) => client.get<LeadPage>(`${BASE}/leads`, { query: leadQuery(query) }),
    /** The lead; for a field person it may be the read-only view of someone else's lead they visited. */
    lead: (id: string) => client.get<ApiLead | ApiLeadReadOnly>(`${BASE}/leads/${enc(id)}`),
    createLead: (body: LeadCreateInput, idempotencyKey?: string) =>
      client.post<ApiLead>(`${BASE}/leads`, body, { idempotencyKey }),
    updateLead: (id: string, body: LeadPatchInput, idempotencyKey?: string) =>
      client.patch<ApiLead>(`${BASE}/leads/${enc(id)}`, body, { idempotencyKey }),
    addNote: (id: string, body: LeadNoteInput, idempotencyKey?: string) =>
      client.post<ApiLead>(`${BASE}/leads/${enc(id)}/notes`, body, { idempotencyKey }),
    assign: (body: AssignInput, idempotencyKey?: string) =>
      client.post<AssignResult>(`${BASE}/leads/assign`, body, { idempotencyKey }),
    assignees: () => client.get<Assignee[]>(`${BASE}/assignees`),

    // Visits (lane A2 serves these).
    requestPhotoUpload: (body: VisitUploadRequest, idempotencyKey?: string) =>
      client.post<VisitUploadTicket>(`${BASE}/visits/upload`, body, { idempotencyKey }),
    recordVisit: (body: VisitInput, idempotencyKey: string) =>
      client.post<VisitResult>(`${BASE}/visits`, body, { idempotencyKey }),
    leadVisits: (leadId: string) => client.get<ApiVisit[]>(`${BASE}/leads/${enc(leadId)}/visits`),
    visits: (query: VisitListQuery = {}) => client.get<ApiVisit[]>(`${BASE}/visits`, { query: query as Query }),
    visitPhoto: (id: string) => client.get<VisitPhotoLink>(`${BASE}/visits/${enc(id)}/photo`),
    scoreboard: (query: ScoreboardQuery) =>
      client.get<ScoreRow[]>(`${BASE}/scoreboard`, { query: query as unknown as Query }),

    /** The staff profile's "Admissions visits" switch. */
    setStaffField: (staffId: string, body: StaffFieldInput, idempotencyKey?: string) =>
      client.put<StaffFieldResult>(`${BASE}/staff/${enc(staffId)}/field`, body, { idempotencyKey }),
  }
}

export type AdmissionsApi = ReturnType<typeof createAdmissionsApi>
