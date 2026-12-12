// Homework for the selected child: a list grouped by the day it was posted (older pages load as you scroll), the
// "Done" tick (optimistic, rolled back on a failed write) and a detail view. A deep link's ?hw= opens that homework,
// loading older pages until it turns up. Opening a homework tells the school its family has seen it, once.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FlatList, Linking, ScrollView, StyleSheet, type ScrollViewInstance } from 'react-native'
import { ApiError } from '@shared/api/client'
import { formatDate, parseISODate, relativeDay } from '@shared/format'
import type { ApiHomework } from '@shared/learning'
import type { Child } from '../../data/children'
import {
  homeworkAttachmentUrl,
  markHomeworkSeen,
  useChildHomework,
  useSetHomeworkDone,
  useToday,
} from '../../data/learning'
import { useT } from '../../i18n'
import { dueState, groupByPostedDay } from '../../learning/rules'
import { pSpace } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { useScrollTopOnBlur } from '../../ui/parent/useScrollTopOnBlur'
import { useToast } from '../../ui'
import { PText } from '../../ui/parent'
import { Loadable } from '../Loadable'
import { HomeworkDetail, HomeworkRow } from '../parent/learningHomework'
import { LearningEmpty, useLearningContent, useReportUpdatedAt, type LearningUpdatedAt } from '../parent/learningLayout'

type Row = { kind: 'day'; day: string } | { kind: 'work'; h: ApiHomework }

interface HomeworkTabProps {
  child: Child
  /** Told when the list was fetched, for the line over the page title. */
  onUpdatedAt?: LearningUpdatedAt
  /** A linked homework to open (a deep link's ?hw=). */
  openId?: string | null
  /** Called once the link has been dealt with (opened, or found not to be there), so it is not applied again. */
  onLinkHandled?: () => void
}

export function HomeworkTab({ child, onUpdatedAt, openId, onLinkHandled }: HomeworkTabProps) {
  const t = useT('parentLearn')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const today = useToday()
  const content = useLearningContent()
  // The detail (or the empty state) and the list each go back to the top when Learning is left.
  const detailRef = useScrollTopOnBlur<ScrollViewInstance>()
  const listRef = useScrollTopOnBlur<FlatList<Row>>()
  const listContent = useLearningContent(pSpace.md)
  const { query, items, refs } = useChildHomework(child.id)
  const { toggle: setDone, busy } = useSetHomeworkDone(child.id)
  const [selectedId, setSelectedId] = useState<string | null>(openId ?? null)

  useEffect(() => {
    if (openId) setSelectedId(openId)
  }, [openId])

  const selected = selectedId ? items.find((h) => h.id === selectedId) : undefined
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query
  // A failed read of an older page (or a refresh) leaves status 'error' with the list still held: keep showing the list.
  const hasData = query.data !== undefined

  // A linked homework that is not on the pages loaded so far may be on an older one. Paging stops at the end of the
  // list, and at the first page that fails to load (offline, server error): then the list shows, with one note.
  useEffect(() => {
    if (!selectedId || selected || !hasData) return
    if (hasNextPage && !isFetchNextPageError) {
      if (!isFetchingNextPage) void fetchNextPage()
    } else {
      setSelectedId(null)
      toast.show(t('native.learning.hw.notFound'), 'info')
      onLinkHandled?.()
    }
    // toast, t and onLinkHandled are stable enough for this guard; the effect is driven by the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selected, hasData, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage])

  // The family opened it: tell the school (once per child and homework).
  const selectedHwId = selected?.id
  useEffect(() => {
    if (selectedHwId) void markHomeworkSeen(child.id, selectedHwId)
  }, [child.id, selectedHwId])

  // The link is spent once its homework is on screen.
  useEffect(() => {
    if (selectedHwId && selectedHwId === openId) onLinkHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedHwId, openId])

  const toggle = useCallback(
    async (h: ApiHomework) => {
      try {
        await setDone(h.id, !h.done)
      } catch (error) {
        const offline = error instanceof ApiError && (error.code === 'network_error' || error.code === 'timeout')
        toast.show(offline ? t('native.learning.hw.needsNetwork') : t('homework.doneFailed'), 'error')
      }
    },
    [setDone, toast, t],
  )

  const openAttachment = useCallback(
    async (h: ApiHomework) => {
      try {
        const url = await homeworkAttachmentUrl(h.id)
        if (!/^https:\/\//i.test(url)) throw new Error('not a web link')
        await Linking.openURL(url)
      } catch {
        toast.show(t('homework.openFailed'), 'error')
      }
    },
    [toast, t],
  )

  const rows = useMemo<Row[]>(
    () =>
      groupByPostedDay(items).flatMap((g) => [
        { kind: 'day', day: g.day } as Row,
        ...g.items.map((h): Row => ({ kind: 'work', h })),
      ]),
    [items],
  )

  const dayLabel = (day: string) => (day === today ? c('today') : formatDate(parseISODate(day), { lang }))
  const dueText = useCallback(
    (h: ApiHomework) => {
      const date = formatDate(parseISODate(h.dueDate), { lang })
      if (h.dueDate < today)
        return relativeDay(h.dueDate, today) === 'yesterday'
          ? t('homework.wasDue.yesterday')
          : t('homework.wasDue.on', { date })
      const rel = relativeDay(h.dueDate, today)
      return rel === 'today'
        ? t('homework.due.today')
        : rel === 'tomorrow'
          ? t('homework.due.tomorrow')
          : t('homework.due.on', { date })
    },
    [lang, today, t],
  )
  // Stable for the memoised rows.
  const onToggleRow = useCallback((h: ApiHomework) => void toggle(h), [toggle])

  const status = hasData ? 'success' : query.status
  const showList = status === 'success' && !selected && items.length > 0
  useReportUpdatedAt(onUpdatedAt, query.dataUpdatedAt)

  if (!showList) {
    return (
      <ScrollView ref={detailRef} contentContainerStyle={content}>
        <Loadable status={status} error={query.error} retry={() => void query.refetch()}>
          {selected ? (
            <HomeworkDetail
              h={selected}
              refs={refs}
              today={today}
              busy={busy.has(selected.id)}
              onBack={() => setSelectedId(null)}
              onToggle={() => void toggle(selected)}
              onOpenFile={() => void openAttachment(selected)}
              dueText={dueText}
              lang={lang}
            />
          ) : (
            <LearningEmpty
              title={t('homework.empty.title')}
              description={t('homework.empty.description', { name: child.name.split(' ')[0] ?? child.name })}
            />
          )}
        </Loadable>
      </ScrollView>
    )
  }

  return (
    <FlatList
      ref={listRef}
      data={rows}
      keyExtractor={(r) => (r.kind === 'day' ? `day-${r.day}` : r.h.id)}
      contentContainerStyle={listContent}
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
      }}
      refreshing={query.isRefetching && !isFetchingNextPage}
      onRefresh={() => void query.refetch()}
      ListFooterComponent={
        isFetchingNextPage ? (
          <PText variant="bodySm" tone="variant" style={styles.footer}>
            {t('native.learning.hw.loadingMore')}
          </PText>
        ) : undefined
      }
      renderItem={({ item }) =>
        item.kind === 'day' ? (
          <PText variant="label" tone="variant" style={styles.day} accessibilityRole="header">
            {dayLabel(item.day)}
          </PText>
        ) : (
          <HomeworkRow
            h={item.h}
            refs={refs}
            state={dueState(item.h, today, !!item.h.done)}
            busy={busy.has(item.h.id)}
            dueText={dueText}
            onOpen={setSelectedId}
            onToggle={onToggleRow}
            tr={t}
          />
        )
      }
    />
  )
}

const styles = StyleSheet.create({
  footer: { textAlign: 'center', padding: pSpace.md },
  day: { marginTop: pSpace.sm, textTransform: 'uppercase' },
})
