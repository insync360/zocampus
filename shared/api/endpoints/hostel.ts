// Hostel layout (Dec 2026): the calls to /v1/hostel. The contract is shared/hostel.ts; the server is
// server/src/routes/hostel-layout.ts. Every write carries an Idempotency-Key and answers with the whole building as it
// now is; moving a floor, room or bed answers with its building too.
import type {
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
  }
}

export type HostelApi = ReturnType<typeof createHostelApi>
