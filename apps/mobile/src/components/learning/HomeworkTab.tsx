// Homework for the selected child: a list grouped by the day it was posted (older pages load as you scroll), the
// "Done" tick (optimistic, rolled back on a failed write) and a detail view. A deep link's ?hw= opens that homework,
// loading older pages until it turns up. Opening a homework tells the school its family has seen it, once.
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { FlatList, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ApiError } from '@shared/api/client'
import { formatDate, formatTime, parseISODate, relativeDay } from '@shared/format'
import type { ApiHomework, LearningRefs } from '@shared/learning'
import type { Child } from '../../data/children'
import {
  homeworkAttachmentUrl,
  markHomeworkSeen,
  useChildHomework,
  useSetHomeworkDone,
  useToday,
} from '../../data/learning'
import { useT, type TFunction } from '../../i18n'
import { dueState, groupByPostedDay, type DueState } from '../../learning/rules'
import { usePrefs } from '../../store/prefs'
import { colors, radii, hitSlopFor, sizes } from '../../theme'
import { Button, Card, EmptyState, Text, useRoleAccent, useToast } from '../../ui'
import { Loadable } from '../Loadable'
import { UpdatedAt } from '../UpdatedAt'
import { Pill } from './Pill'

type Row = { kind: 'day'; day: string } | { kind: 'work'; h: ApiHomework }

const subjectOf = (refs: LearningRefs, h: ApiHomework) => {
  const s = refs.subjects.find((x) => x.id === h.subjectId)
  return s ? (s.shortName ?? s.name) : ''
}
const subjectName = (refs: LearningRefs, h: ApiHomework) => refs.subjects.find((x) => x.id === h.subjectId)?.name ?? ''
const teacherOf = (refs: LearningRefs, h: ApiHomework, fallback: string) =>
  refs.teachers.find((x) => x.id === h.teacherId)?.name ?? fallback

interface HomeworkTabProps {
  child: Child
  /** A linked homework to open (a deep link's ?hw=). */
  openId?: string | null
  /** Called once the link has been dealt with (opened, or found not to be there), so it is not applied again. */
  onLinkHandled?: () => void
}

export function HomeworkTab({ child, openId, onLinkHandled }: HomeworkTabProps) {
  const t = useT('parentLearn')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const today = useToday()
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

  return (
    <Loadable status={hasData ? 'success' : query.status} error={query.error} retry={() => void query.refetch()}>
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
      ) : items.length === 0 ? (
        <EmptyState
          title={t('homework.empty.title')}
          description={t('homework.empty.description', { name: child.name.split(' ')[0] ?? child.name })}
        />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => (r.kind === 'day' ? `day-${r.day}` : r.h.id)}
          contentContainerStyle={styles.list}
          onEndReachedThreshold={0.5}
          onEndReached={() => {
            if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
          }}
          refreshing={query.isRefetching && !isFetchingNextPage}
          onRefresh={() => void query.refetch()}
          ListHeaderComponent={<UpdatedAt at={query.dataUpdatedAt} />}
          ListFooterComponent={
            isFetchingNextPage ? (
              <Text variant="caption" tone="ink3" style={styles.footer}>
                {t('native.learning.hw.loadingMore')}
              </Text>
            ) : undefined
          }
          renderItem={({ item }) =>
            item.kind === 'day' ? (
              <Text variant="caption" tone="ink3" weight="bold" style={styles.day} accessibilityRole="header">
                {dayLabel(item.day)}
              </Text>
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
      )}
    </Loadable>
  )
}

interface RowProps {
  h: ApiHomework
  refs: LearningRefs
  state: DueState
  busy: boolean
  dueText: (h: ApiHomework) => string
  onOpen: (id: string) => void
  onToggle: (h: ApiHomework) => void
  tr: TFunction
}

/** One homework (memoised: the list can pass 50 rows; its callbacks are stable and take the homework). */
const HomeworkRow = memo(function HomeworkRow({ h, refs, state, busy, dueText, onOpen, onToggle, tr }: RowProps) {
  const accent = useRoleAccent()
  const done = !!h.done
  const meta = `${subjectOf(refs, h)} · ${teacherOf(refs, h, tr('homework.teacher'))} · ${dueText(h)}`
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={tr('homework.doneFor', { title: h.title })}
        accessibilityState={{ checked: done, disabled: busy }}
        disabled={busy}
        onPress={() => onToggle(h)}
        hitSlop={hitSlopFor(BOX)}
        style={[styles.box, done && { backgroundColor: accent, borderColor: accent }, busy && styles.busy]}
      >
        {done ? (
          <Text variant="caption" weight="bold" tone="onAccent" accessible={false}>
            ✓
          </Text>
        ) : null}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${h.title}, ${meta}`}
        onPress={() => onOpen(h.id)}
        style={styles.rowBody}
      >
        <Text variant="body" weight="semibold" tone={done ? 'ink3' : 'ink'} style={done ? styles.struck : undefined}>
          {h.title}
        </Text>
        <Text variant="caption" tone={state === 'overdue' ? 'bad' : 'ink3'}>
          {meta}
        </Text>
        {h.attachment ? (
          <Text variant="caption" tone="ink3">
            {tr('homework.hasAttachment')}
          </Text>
        ) : null}
      </Pressable>
    </View>
  )
})

interface DetailProps {
  h: ApiHomework
  refs: LearningRefs
  today: string
  busy: boolean
  lang: 'en' | 'hi' | 'kn' | 'te'
  dueText: (h: ApiHomework) => string
  onBack: () => void
  onToggle: () => void
  onOpenFile: () => void
}

function HomeworkDetail({ h, refs, today, busy, lang, dueText, onBack, onToggle, onOpenFile }: DetailProps) {
  const t = useT('parentLearn')
  const done = !!h.done
  const state = dueState(h, today, done)
  const [date, time] = h.postedAt.split('T')
  return (
    <ScrollView contentContainerStyle={styles.detail}>
      <Button tone="secondary" label={t('native.learning.hw.back')} onPress={onBack} />
      <Card style={styles.card}>
        <Text variant="caption" tone="ink3" weight="bold">
          {subjectName(refs, h)}
        </Text>
        <Text
          variant="heading"
          accessibilityRole="header"
          tone={done ? 'ink3' : 'ink'}
          style={done ? styles.struck : undefined}
        >
          {h.title}
        </Text>
        <Text variant="body" tone="ink2">
          {dueText(h)}
        </Text>
        <Pill
          variant={done ? 'good' : state === 'overdue' ? 'bad' : 'neutral'}
          label={
            done
              ? t('homework.status.done')
              : state === 'overdue'
                ? t('homework.status.pastDue')
                : t('homework.status.toDo')
          }
        />
        {h.description ? <Text variant="body">{h.description}</Text> : null}
        {h.attachment ? (
          h.attachment.hasFile ? (
            <Button
              tone="secondary"
              label={t('native.learning.hw.openFile', { name: h.attachment.fileName })}
              onPress={onOpenFile}
            />
          ) : (
            <Text variant="caption" tone="ink3">
              {h.attachment.fileName} · {t('native.learning.hw.noFile')}
            </Text>
          )
        ) : null}
        <Text variant="caption" tone="ink3">
          {t('homework.postedBy', {
            teacher: teacherOf(refs, h, t('homework.teacher')),
            date: formatDate(parseISODate(date ?? h.dueDate), { lang }),
            time: formatTime(time ?? '00:00'),
          })}
        </Text>
      </Card>
      <Button
        label={done ? t('homework.markNotDone') : t('homework.markDone')}
        tone={done ? 'secondary' : 'primary'}
        disabled={busy}
        onPress={onToggle}
      />
    </ScrollView>
  )
}

/** The done checkbox: drawn at 28 dp, pressed in a 48 dp target. */
const BOX = 28

const styles = StyleSheet.create({
  list: { paddingBottom: 24, gap: 4 },
  footer: { textAlign: 'center', padding: 12 },
  day: { marginTop: 12, textTransform: 'uppercase' },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.card,
    padding: 12,
  },
  box: {
    width: BOX,
    height: BOX,
    marginTop: 2,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.ink3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  busy: { opacity: 0.5 },
  rowBody: { flex: 1, gap: 2, minHeight: sizes.control },
  struck: { textDecorationLine: 'line-through' },
  detail: { gap: 12, paddingBottom: 24 },
  card: { gap: 8 },
})
