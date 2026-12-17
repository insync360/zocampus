// The night roll call on the website (Hostel, Task 12): the night's overview, one building's register, the admin's
// correction (with a reason) and the "roll call expected by" time. Reads the API in every school (there is no mock).
// Each write sends its own idempotency key; a correction refreshes the night's overview and the register.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiRollcall, RollcallCorrectInput } from '@shared/hostel-rollcall'
import { newIdempotencyKey } from '@/lib/api'
import { apiIdOf } from '@/data/people/read'
import { hostelApi } from './api'

export const rollcallKeys = {
  all: ['hostel', 'rollcall'] as const,
  night: (night: string) => ['hostel', 'rollcall', 'night', night] as const,
  register: (buildingId: string, night: string) => ['hostel', 'rollcall', 'register', buildingId, night] as const,
  /** The parent's line for one child. */
  childLine: (studentId: string) => ['hostel', 'child-line', studentId] as const,
}

export const useRollcallNight = (night: string) =>
  useQuery({ queryKey: rollcallKeys.night(night), queryFn: () => hostelApi.rollcalls(night), refetchInterval: 60_000 })

export const useRollcallRegister = (buildingId: string | null, night: string) =>
  useQuery({
    queryKey: rollcallKeys.register(buildingId ?? '', night),
    queryFn: () => hostelApi.rollcall(buildingId!, night),
    enabled: Boolean(buildingId),
  })

export function useCorrectRollcall() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { buildingId: string; night: string; body: RollcallCorrectInput }) =>
      hostelApi.correctRollcall(v.buildingId, v.night, v.body, newIdempotencyKey()),
    onSuccess: (rollcall: ApiRollcall) => {
      client.setQueryData(rollcallKeys.register(rollcall.buildingId, rollcall.night), rollcall)
      void client.invalidateQueries({ queryKey: rollcallKeys.night(rollcall.night) })
    },
  })
}

export function useSetRollcallBy() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (rollcallBy: string) => hostelApi.setRollcallSettings({ rollcallBy }, newIdempotencyKey()),
    onSuccess: () => void client.invalidateQueries({ queryKey: rollcallKeys.all }),
  })
}

/**
 * The id the parent's hostel line asks with: the API id of the child (parent screens hold app ids such as stu-ananya
 * for bridged demo children, which the server refuses), or nothing for a child the API does not know.
 */
export const hostelLineStudentId = (appId: string | null | undefined): string | undefined =>
  appId ? apiIdOf(appId) : undefined

/** The parent's hostel line for their child, only while the school has Hostel on. */
export const useChildHostelLine = (studentId: string | null | undefined, hostelOn: boolean) =>
  useQuery({
    queryKey: rollcallKeys.childLine(studentId ?? ''),
    queryFn: () => hostelApi.childLine(studentId!),
    enabled: Boolean(studentId) && hostelOn,
    retry: false,
    staleTime: 5 * 60_000,
  })
