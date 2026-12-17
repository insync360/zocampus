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
  }
}

export type HostelApi = ReturnType<typeof createHostelApi>
