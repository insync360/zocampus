// The Learning tab's reads and writes: a child's homework (paged), the child's published results and the section's
// timetable. Every query key starts with childKey(childId), so one child's data never shows under another (and a
// switch of child opens the cached copy of that child, not the last one's).
//
// Writes: the "Done" tick is optimistic and rolls back (that homework only) when the server refuses or the network is
// down; "seen" is sent once per child and homework, remembered across launches (the server counts a family once anyway).
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query'
import { useCallback, useEffect, useMemo } from 'react'
import { AppState } from 'react-native'
import type { ApiHomework, HomeworkList, LearningRefs } from '@shared/learning'
import { weekRange } from '@shared/timetable'
import { istNow } from '../learning/rules'
import { childKey } from './children'
import { examsApi, learningApi, timetableApi } from './client'
import { useMe } from './me'

type HomeworkPages = InfiniteData<HomeworkList, string | null>

export const homeworkKey = (childId: string) => childKey(childId, 'homework')
export const resultsKey = (childId: string) => childKey(childId, 'results')
export const timetableKey = (childId: string, sectionId: string, from: string) =>
  childKey(childId, 'timetable', sectionId, from)

/** The server's date in India when it said so (GET /v1/me), else the phone's clock moved to IST. */
export function useToday(): string {
  const me = useMe()
  const { data, dataUpdatedAt, refetch } = me
  // Back in the foreground on a later day than the one /me gave (the app sat in the background overnight): ask again.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !data?.today) return
      const skew = data.now ? Date.parse(data.now) - dataUpdatedAt : 0
      if (istNow(Date.now(), skew).date !== data.today) void refetch()
    })
    return () => sub.remove()
  }, [data?.today, data?.now, dataUpdatedAt, refetch])
  return data?.today ?? istNow(Date.now()).date
}

export interface ChildHomework {
  items: ApiHomework[]
  refs: LearningRefs
}

/** A child's homework, newest first, a page at a time (`fetchNextPage` when the list ends). */
export function useChildHomework(childId: string | null) {
  const query = useInfiniteQuery({
    queryKey: childId ? homeworkKey(childId) : ['child', 'none', 'homework'],
    enabled: !!childId,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => learningApi.childHomeworkPage(childId as string, pageParam),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
  const data = useMemo<ChildHomework>(() => {
    const pages = query.data?.pages ?? []
    const seen = new Set<string>()
    const items: ApiHomework[] = []
    for (const page of pages) {
      for (const h of page.homework) {
        if (seen.has(h.id)) continue
        seen.add(h.id)
        items.push(h)
      }
    }
    return {
      items,
      refs: {
        sections: pages.flatMap((p) => p.refs.sections),
        subjects: pages.flatMap((p) => p.refs.subjects),
        teachers: pages.flatMap((p) => p.refs.teachers),
      },
    }
  }, [query.data])
  return { query, ...data }
}

function setDoneInCache(client: QueryClient, childId: string, homeworkId: string, done: boolean) {
  client.setQueryData<HomeworkPages>(
    homeworkKey(childId),
    (old) =>
      old && {
        ...old,
        pages: old.pages.map((p) => ({
          ...p,
          homework: p.homework.map((h) => (h.id === homeworkId ? { ...h, done } : h)),
        })),
      },
  )
}

type DoneVars = { homeworkId: string; done: boolean }
const doneKey = (childId: string) => childKey(childId, 'homework-done')
// Ticks in flight, by child and homework. Module level, so a screen that is closed and opened again cannot send a second.
const doneInFlight = new Set<string>()
// Writes pending per child: the list is read again from the server only once the last has settled.
const doneOutstanding = new Map<string, number>()

const doneOf = (data: HomeworkPages | undefined, homeworkId: string): boolean | undefined => {
  for (const page of data?.pages ?? []) {
    const found = page.homework.find((h) => h.id === homeworkId)
    if (found) return !!found.done
  }
  return undefined
}

/**
 * PUT /v1/homework/:id/done, optimistic: the tick shows at once and goes back if the write fails. A failure puts back
 * that homework's own tick only (never a snapshot of the whole list, which would undo another tick made meanwhile).
 * `toggle` resolves false when that homework already has a write in flight; it throws when the write fails.
 */
export function useSetHomeworkDone(childId: string) {
  const client = useQueryClient()
  const mutation = useMutation({
    mutationKey: doneKey(childId),
    mutationFn: ({ homeworkId, done }: DoneVars) => learningApi.setDone(homeworkId, childId, done),
    onMutate: async ({ homeworkId, done }) => {
      doneOutstanding.set(childId, (doneOutstanding.get(childId) ?? 0) + 1)
      await client.cancelQueries({ queryKey: homeworkKey(childId) })
      const before = doneOf(client.getQueryData<HomeworkPages>(homeworkKey(childId)), homeworkId)
      setDoneInCache(client, childId, homeworkId, done)
      return { before }
    },
    onError: (_error, { homeworkId }, context) => {
      if (context?.before !== undefined) setDoneInCache(client, childId, homeworkId, context.before)
    },
    onSettled: () => {
      const left = (doneOutstanding.get(childId) ?? 1) - 1
      if (left > 0) doneOutstanding.set(childId, left)
      else {
        doneOutstanding.delete(childId)
        void client.invalidateQueries({ queryKey: homeworkKey(childId) })
      }
    },
  })
  const { mutateAsync } = mutation
  const toggle = useCallback(
    async (homeworkId: string, done: boolean): Promise<boolean> => {
      const key = `${childId}:${homeworkId}`
      if (doneInFlight.has(key)) return false
      doneInFlight.add(key)
      try {
        await mutateAsync({ homeworkId, done })
        return true
      } finally {
        doneInFlight.delete(key)
      }
    },
    [childId, mutateAsync],
  )
  // Which homework have a write in flight, from the mutation cache: it shows again after a screen is reopened.
  const pending = useMutationState({
    filters: { mutationKey: doneKey(childId), status: 'pending' },
    select: (m) => (m.state.variables as DoneVars | undefined)?.homeworkId ?? '',
  })
  const busy = useMemo<ReadonlySet<string>>(() => new Set(pending), [pending])
  return { toggle, busy }
}

const SEEN_STORAGE_KEY = 'zocampus.homework-seen'
/** How many recent child:homework pairs are remembered. */
const SEEN_KEEP = 300
let seenSent: Set<string> | null = null
let seenLoading: Promise<Set<string>> | null = null

async function loadSeen(): Promise<Set<string>> {
  if (seenSent) return seenSent
  seenLoading ??= (async () => {
    let saved: string[] = []
    try {
      const raw = await AsyncStorage.getItem(SEEN_STORAGE_KEY)
      const parsed: unknown = raw ? JSON.parse(raw) : []
      if (Array.isArray(parsed)) saved = parsed.filter((x): x is string => typeof x === 'string')
    } catch {
      // Nothing readable: start empty (a repeat "seen" is harmless, the server counts a family once).
    }
    seenSent = new Set(saved)
    return seenSent
  })()
  return seenLoading
}

function saveSeen(set: Set<string>) {
  // A Set keeps insertion order: the oldest go first.
  const recent = [...set].slice(-SEEN_KEEP)
  AsyncStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(recent)).catch(() => undefined)
}

/**
 * POST /v1/homework/:id/seen: the first time a child's homework is opened, remembered across launches. A failure forgets
 * it, so the next open tries again; success is never sent twice. Returns whether a request was made.
 */
export async function markHomeworkSeen(childId: string, homeworkId: string): Promise<boolean> {
  const sent = await loadSeen()
  const key = `${childId}:${homeworkId}`
  if (sent.has(key)) return false
  sent.add(key)
  saveSeen(sent)
  try {
    await learningApi.markSeen(homeworkId, childId)
  } catch {
    sent.delete(key)
    saveSeen(sent)
  }
  return true
}

/** For tests: forget what was sent, in memory and in storage. */
export async function resetSeenForTests() {
  seenSent = null
  seenLoading = null
  await AsyncStorage.removeItem(SEEN_STORAGE_KEY)
}

/** For tests: the app was closed and opened again (what was saved stays, memory is lost). */
export function relaunchForTests() {
  seenSent = null
  seenLoading = null
}

/** GET /v1/homework/:id/attachment: a short-lived signed link. */
export const homeworkAttachmentUrl = async (homeworkId: string): Promise<string> =>
  (await learningApi.attachmentLink(homeworkId)).url

/** GET /v1/students/:id/results: the published results, each with its frozen report card. */
export function useChildResults(childId: string | null) {
  return useQuery({
    queryKey: childId ? resultsKey(childId) : ['child', 'none', 'results'],
    enabled: !!childId,
    queryFn: () => examsApi.studentResults(childId as string),
  })
}

/** GET /v1/timetable/sections/:id for this week and the next. */
export function useSectionTimetable(childId: string | null, sectionId: string | null, today: string) {
  const range = weekRange(today)
  return useQuery({
    queryKey: childId && sectionId ? timetableKey(childId, sectionId, range.from) : ['child', 'none', 'timetable'],
    enabled: !!childId && !!sectionId,
    queryFn: () => timetableApi.section(sectionId as string, range),
  })
}
