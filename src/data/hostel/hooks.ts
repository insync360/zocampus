// Hostel (Dec 2026): the layout and its writes. Hostel screens read the API in every school (there is no mock). A write
// answers with the whole building, which replaces it in the cached layout, so a screen redraws without a refetch; the
// layout is refetched too, for the occupancy line. Each write sends its own idempotency key.
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type {
  AllotInput,
  ApiAllotment,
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
} from '@shared/hostel'
import { newIdempotencyKey } from '@/lib/api'
import { feesKeys } from '@/data/fees/loaders'
import { hostelApi } from './api'
import { occupancyOf } from './view'

export const hostelKeys = {
  layout: ['hostel', 'layout'] as const,
  /** Task 9: the current year's fee categories. */
  categories: ['hostel', 'fee-categories'] as const,
  allotments: ['hostel', 'allotments'] as const,
  bedAllotments: (bedId: string) => ['hostel', 'allotments', 'bed', bedId] as const,
  studentAllotments: (studentId: string) => ['hostel', 'allotments', 'student', studentId] as const,
}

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

// ── Allotments and the hostel fee (Task 9) ───────────────────────────────────────────────────────────────────────────

export const useFeeCategories = (enabled = true) =>
  useQuery({ queryKey: hostelKeys.categories, queryFn: () => hostelApi.feeCategories(), enabled })

export const useBedAllotments = (bedId: string | null) =>
  useQuery({ queryKey: hostelKeys.bedAllotments(bedId ?? ''), queryFn: () => hostelApi.bedAllotments(bedId!), enabled: Boolean(bedId) })

export const useStudentAllotments = (studentId: string | null | undefined, enabled = true) =>
  useQuery({
    queryKey: hostelKeys.studentAllotments(studentId ?? ''),
    queryFn: () => hostelApi.studentAllotments(studentId!),
    enabled: enabled && Boolean(studentId),
  })

/** A write about a boarder: the bed map, every allotment list and the fee accounts (the hostel fee) load again. */
function useStayWrite<V, R>(write: (v: V, key: string) => Promise<R>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: V) => write(v, newIdempotencyKey()),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: hostelKeys.layout }),
        client.invalidateQueries({ queryKey: hostelKeys.allotments }),
        client.invalidateQueries({ queryKey: feesKeys.all }),
      ])
    },
  })
}

export const useAllot = () => useStayWrite((body: AllotInput, key): Promise<ApiAllotment> => hostelApi.allot(body, key))
export const useMove = () =>
  useStayWrite((v: { id: string; body: MoveInput }, key): Promise<ApiAllotment> => hostelApi.move(v.id, v.body, key))
export const useVacate = () =>
  useStayWrite((v: { id: string; body: VacateInput }, key): Promise<ApiAllotment> => hostelApi.vacate(v.id, v.body, key))
export const useChargeStay = () =>
  useStayWrite((v: { id: string; body: StayChargeInput }, key) => hostelApi.chargeStay(v.id, v.body, key))

function useCategoryWrite<V>(write: (v: V, key: string) => Promise<unknown>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: V) => write(v, newIdempotencyKey()),
    onSuccess: () => client.invalidateQueries({ queryKey: hostelKeys.categories }),
  })
}

export const useCreateFeeCategory = () => useCategoryWrite((body: FeeCategoryInput, key) => hostelApi.createFeeCategory(body, key))
export const usePatchFeeCategory = () =>
  useCategoryWrite((v: { id: string; body: FeeCategoryPatchInput }, key) => hostelApi.patchFeeCategory(v.id, v.body, key))
