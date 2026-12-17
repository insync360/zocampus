// Hostel (Dec 2026): the calls to /v1/hostel. The contract is shared/hostel.ts; the server is
// server/src/routes/hostel-layout.ts (layout writes answer with the whole building as it now is),
// hostel-allotments.ts (allot, move, vacate: each answers with the allotment) and hostel-fees.ts (fee categories, and
// charging a stay never charged). Every write carries an Idempotency-Key.
import type {
  AllotInput,
  ApiAllotment,
  ApiAllotmentList,
  ApiHostelFeeCategory,
  ApiHostelFeeCategoryList,
  ApiStayCharge,
  FeeCategoryInput,
  FeeCategoryPatchInput,
  MoveInput,
  StayChargeInput,
  VacateInput,
  ApiHostelBuilding,
  ApiHostelLayout,
  BedPatchInput,
  BuildingInput,
  BuildingPatchInput,
  FloorInput,
  FloorPatchInput,
  QuickRoomsInput,
  RoomInput,
  RoomPatchInput,
  WardensInput,
} from '../../hostel'
import type {
  ApiHostelChildLine,
  ApiRollcall,
  ApiRollcallSettings,
  ApiRollcallSummary,
  ApiRollcallWrite,
  RollcallCorrectInput,
  RollcallMarksInput,
  RollcallSettingsInput,
} from '../../hostel-rollcall'
import type { EndpointClient } from './client'

const BASE = '/v1/hostel'
const enc = encodeURIComponent

export function createHostelApi(client: EndpointClient) {
  return {
    layout: () => client.get<ApiHostelLayout>(`${BASE}/layout`),
    createBuilding: (body: BuildingInput, idempotencyKey: string) =>
      client.post<ApiHostelBuilding>(`${BASE}/buildings`, body, { idempotencyKey }),
    patchBuilding: (id: string, body: BuildingPatchInput, idempotencyKey: string) =>
      client.patch<ApiHostelBuilding>(`${BASE}/buildings/${enc(id)}`, body, { idempotencyKey }),
    setWardens: (id: string, body: WardensInput, idempotencyKey: string) =>
      client.put<ApiHostelBuilding>(`${BASE}/buildings/${enc(id)}/wardens`, body, { idempotencyKey }),
    createFloor: (buildingId: string, body: FloorInput, idempotencyKey: string) =>
      client.post<ApiHostelBuilding>(`${BASE}/buildings/${enc(buildingId)}/floors`, body, { idempotencyKey }),
    patchFloor: (id: string, body: FloorPatchInput, idempotencyKey: string) =>
      client.patch<ApiHostelBuilding>(`${BASE}/floors/${enc(id)}`, body, { idempotencyKey }),
    quickRooms: (floorId: string, body: QuickRoomsInput, idempotencyKey: string) =>
      client.post<ApiHostelBuilding>(`${BASE}/floors/${enc(floorId)}/quick-rooms`, body, { idempotencyKey }),
    createRoom: (floorId: string, body: RoomInput, idempotencyKey: string) =>
      client.post<ApiHostelBuilding>(`${BASE}/floors/${enc(floorId)}/rooms`, body, { idempotencyKey }),
    patchRoom: (id: string, body: RoomPatchInput, idempotencyKey: string) =>
      client.patch<ApiHostelBuilding>(`${BASE}/rooms/${enc(id)}`, body, { idempotencyKey }),
    patchBed: (id: string, body: BedPatchInput, idempotencyKey: string) =>
      client.patch<ApiHostelBuilding>(`${BASE}/beds/${enc(id)}`, body, { idempotencyKey }),

    // Allotments (Task 5) and the hostel fee (Task 7).
    allot: (body: AllotInput, idempotencyKey: string) =>
      client.post<ApiAllotment>(`${BASE}/allotments`, body, { idempotencyKey }),
    move: (id: string, body: MoveInput, idempotencyKey: string) =>
      client.post<ApiAllotment>(`${BASE}/allotments/${enc(id)}/move`, body, { idempotencyKey }),
    vacate: (id: string, body: VacateInput, idempotencyKey: string) =>
      client.post<ApiAllotment>(`${BASE}/allotments/${enc(id)}/vacate`, body, { idempotencyKey }),
    chargeStay: (id: string, body: StayChargeInput, idempotencyKey: string) =>
      client.post<ApiStayCharge>(`${BASE}/allotments/${enc(id)}/charge`, body, { idempotencyKey }),
    studentAllotments: (studentId: string) =>
      client.get<ApiAllotmentList>(`${BASE}/students/${enc(studentId)}/allotments`),
    bedAllotments: (bedId: string) => client.get<ApiAllotmentList>(`${BASE}/beds/${enc(bedId)}/allotments`),
    /** The current year's categories. */
    feeCategories: () => client.get<ApiHostelFeeCategoryList>(`${BASE}/fee-categories`),
    createFeeCategory: (body: FeeCategoryInput, idempotencyKey: string) =>
      client.post<ApiHostelFeeCategory>(`${BASE}/fee-categories`, body, { idempotencyKey }),
    patchFeeCategory: (id: string, body: FeeCategoryPatchInput, idempotencyKey: string) =>
      client.patch<ApiHostelFeeCategory>(`${BASE}/fee-categories/${enc(id)}`, body, { idempotencyKey }),

    // Night roll call (Task 10; server/src/routes/hostel-rollcall.ts). A warden sees and marks their own buildings.
    /** The night's overview, one line per building (tonight by default). */
    rollcalls: (night?: string) => client.get<ApiRollcallSummary>(`${BASE}/rollcalls`, { query: { night } }),
    rollcall: (buildingId: string, night: string) =>
      client.get<ApiRollcall>(`${BASE}/rollcalls/${enc(buildingId)}/${enc(night)}`),
    /** The warden's marks (any subset). Resend with the same key and clientId: a replay changes nothing. */
    putRollcall: (buildingId: string, night: string, body: RollcallMarksInput, idempotencyKey: string) =>
      client.put<ApiRollcallWrite>(`${BASE}/rollcalls/${enc(buildingId)}/${enc(night)}`, body, { idempotencyKey }),
    /** The admin's correction, with a reason (Task 12's website). */
    correctRollcall: (buildingId: string, night: string, body: RollcallCorrectInput, idempotencyKey: string) =>
      client.post<ApiRollcall>(`${BASE}/rollcalls/${enc(buildingId)}/${enc(night)}/correct`, body, { idempotencyKey }),
    /** The admin's "roll call expected by" time. */
    setRollcallSettings: (body: RollcallSettingsInput, idempotencyKey: string) =>
      client.put<ApiRollcallSettings>(`${BASE}/rollcall-settings`, body, { idempotencyKey }),

    // The parent's hostel line (Task 12): their own child's building, room and bed, or null.
    childLine: (studentId: string) => client.get<ApiHostelChildLine>(`${BASE}/children/${enc(studentId)}`),
  }
}

export type HostelApi = ReturnType<typeof createHostelApi>
