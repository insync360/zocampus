// Hostel (Dec 2026): the layout and its writes. Hostel screens read the API in every school (there is no mock). A write
// answers with the whole building, which replaces it in the cached layout, so a screen redraws without a refetch; the
// layout is refetched too, for the occupancy line. Each write sends its own idempotency key.
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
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
} from '@shared/hostel'
import { newIdempotencyKey } from '@/lib/api'
import { hostelApi } from './api'
import { occupancyOf } from './view'

export const hostelKeys = { layout: ['hostel', 'layout'] as const }

export const useHostelLayout = (enabled = true) =>
  useQuery({ queryKey: hostelKeys.layout, queryFn: () => hostelApi.layout(), enabled })

/** The layout with this building in place of its old self (or added), and the occupancy recounted. */
export function withBuilding(layout: ApiHostelLayout | undefined, building: ApiHostelBuilding): ApiHostelLayout {
  const buildings = layout?.buildings ?? []
  const next = buildings.some((b) => b.id === building.id)
    ? buildings.map((b) => (b.id === building.id ? building : b))
    : [...buildings, building]
  const occupancy = { beds: 0, filled: 0 }
  for (const b of next) {
    if (!b.active) continue
    const o = occupancyOf(b)
    occupancy.beds += o.beds
    occupancy.filled += o.filled
  }
  return { buildings: next, occupancy }
}

function useLayoutWrite<V>(write: (v: V, key: string) => Promise<ApiHostelBuilding>) {
  const client: QueryClient = useQueryClient()
  return useMutation({
    mutationFn: (v: V) => write(v, newIdempotencyKey()),
    onSuccess: async (building) => {
      client.setQueryData<ApiHostelLayout>(hostelKeys.layout, (old) => withBuilding(old, building))
      await client.invalidateQueries({ queryKey: hostelKeys.layout })
    },
  })
}

export const useCreateBuilding = () => useLayoutWrite((body: BuildingInput, key) => hostelApi.createBuilding(body, key))
export const usePatchBuilding = () =>
  useLayoutWrite((v: { id: string; body: BuildingPatchInput }, key) => hostelApi.patchBuilding(v.id, v.body, key))
export const useSetWardens = () =>
  useLayoutWrite((v: { id: string; staffIds: string[] }, key) => hostelApi.setWardens(v.id, { staffIds: v.staffIds }, key))
export const useCreateFloor = () =>
  useLayoutWrite((v: { buildingId: string; body: FloorInput }, key) => hostelApi.createFloor(v.buildingId, v.body, key))
export const usePatchFloor = () =>
  useLayoutWrite((v: { id: string; body: FloorPatchInput }, key) => hostelApi.patchFloor(v.id, v.body, key))
export const useQuickRooms = () =>
  useLayoutWrite((v: { floorId: string; body: QuickRoomsInput }, key) => hostelApi.quickRooms(v.floorId, v.body, key))
export const useCreateRoom = () =>
  useLayoutWrite((v: { floorId: string; body: RoomInput }, key) => hostelApi.createRoom(v.floorId, v.body, key))
export const usePatchRoom = () =>
  useLayoutWrite((v: { id: string; body: RoomPatchInput }, key) => hostelApi.patchRoom(v.id, v.body, key))
export const usePatchBed = () =>
  useLayoutWrite((v: { id: string; body: BedPatchInput }, key) => hostelApi.patchBed(v.id, v.body, key))
