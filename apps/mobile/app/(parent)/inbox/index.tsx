// The parent Inbox: Circulars | Messages | My queries | Calendar for the selected child (the web's ParentInbox; no
// Gallery, Ruling R1). `tab` picks the tab and `id` opens a circular (a notification's link, through routeForLink);
// `tab=calendar&date=YYYY-MM-DD` (Home's week strip, as the web's `?date=`) opens the calendar on that day.
//
// A circular, a conversation or a query opens in place of the list, inside this tab (Back, or Android's back button,
// returns to the list). Separate routes under (parent) would each become a tab of their own in the tab bar.
import { useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View, type ListRenderItem } from 'react-native'
import { ParentHeader } from '../../../src/components/parent/ParentHeader'
import { CalendarTab } from '../../../src/components/inbox/CalendarTab'
import { useCalendarView, type CalendarView } from '../../../src/components/inbox/calendarView'
import { circularsCountText, CircularRow } from '../../../src/components/inbox/CircularsTab'
import { ThreadList, ThreadView } from '../../../src/components/inbox/MessagesTab'
import { QueryList, QueryView } from '../../../src/components/inbox/QueriesTab'
import { useWriteError } from '../../../src/components/inbox/bits'
import { InboxBack, InboxEmpty, InboxUpdated } from '../../../src/components/parent/inboxBits'
import { InboxCircular } from '../../../src/components/parent/inboxCircular'
import { RaiseQuerySheet } from '../../../src/components/parent/inboxRaiseQuery'
import { Loadable } from '../../../src/components/Loadable'
import { useChildren, useSelectedChild, type Child } from '../../../src/data/children'
import { circularsFor, useCirculars, useMarkCircularRead, useToday } from '../../../src/data/inbox'
import {
  queriesFor,
  threadKey,
  threadsFor,
  useCalendar,
  useFamilyPtms,
  useParentQueries,
  useThreads,
} from '../../../src/data/inboxThreads'
import { useT } from '../../../src/i18n'
import { formatTime } from '@shared/format'
import { pSpace } from '../../../src/parentTheme'
import { useToast } from '../../../src/ui'
import { PListScreen, PScreen, PText, SegmentedTabs } from '../../../src/ui/parent'
import type { ApiInboxCircular } from '@shared/circulars'

const INBOX_TABS = ['circulars', 'messages', 'queries', 'calendar'] as const
type InboxTab = (typeof INBOX_TABS)[number]

/** What is open in place of the lists, and for which child: a detail opened for one child never shows under another. */
type Target = { kind: 'circular'; id: string } | { kind: 'thread'; key: string } | { kind: 'query'; id: string }
type Detail = (Target & { childId: string }) | null

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
const tabOf = (v: string | undefined): InboxTab | null =>
  (INBOX_TABS as readonly string[]).includes(v ?? '') ? (v as InboxTab) : null

export default function ParentInbox() {
  const t = useT('parentInbox')
  const params = useLocalSearchParams<{
    tab?: string | string[]
    id?: string | string[]
    date?: string | string[]
    at?: string | string[]
  }>()
  const linkTab = tabOf(one(params.tab))
  const linkId = one(params.id)
  // Home's week strip: `date` plus `at` (a fresh value per tap, so the same day tapped twice is a new link).
  const linkDate = linkTab === 'calendar' ? (one(params.date) ?? null) : null
  const linkAt = one(params.at)
  const { children, status, retry } = useChildren()
  const { child, select } = useSelectedChild()
  const circulars = useCirculars()
  const [tab, setTab] = useState<InboxTab>(linkTab ?? 'circulars')
  const [detail, setDetail] = useState<Detail>(null)
  // The calendar's month and linked day live in a store, above the tabs: switching tab and back keeps where the parent
  // went, and a week-strip link is applied once per tap.
  const calendar = useCalendarView((s) => s.view)
  const setCalendar = useCalendarView((s) => s.setView)
  const applyDayLink = useCalendarView((s) => s.applyLink)
  // A circular named by a link, until the family's circulars are in to say whose it is.
  const [linked, setLinked] = useState<string | null>(
    linkId && (linkTab ?? 'circulars') === 'circulars' ? linkId : null,
  )

  // A link that arrives while the Inbox is open (another notification tapped) moves it.
  useEffect(() => {
    if (!linkTab && !linkId) return
    setTab(linkTab ?? 'circulars')
    setDetail(null)
    setLinked(linkId && (linkTab ?? 'circulars') === 'circulars' ? linkId : null)
    if (linkDate) applyDayLink(linkDate, linkAt)
  }, [linkTab, linkId, linkDate, linkAt])

  // A linked circular opens under the child it is for: the selected child if it's theirs, else the first of the
  // parent's other children it went to (that child is selected first). Anything else is "no longer in your Inbox".
  useEffect(() => {
    if (!linked || !child || !circulars.data) return
    const found = circulars.data.entries.find((c) => c.id === linked)
    const owner = found?.studentIds.includes(child.id)
      ? child.id
      : found?.studentIds.find((id) => children.some((k) => k.id === id))
    setLinked(null)
    if (owner && owner !== child.id) select(owner)
    setDetail({ kind: 'circular', id: linked, childId: owner ?? child.id })
  }, [linked, child, children, circulars.data, select])

  // Switching child goes back to the lists (a detail belongs to the child it was opened for).
  const detailRef = useRef(detail)
  detailRef.current = detail
  useEffect(() => {
    const open = detailRef.current
    if (open && child && open.childId !== child.id) setDetail(null)
  }, [child?.id])

  const back = useCallback(() => setDetail(null), [])
  // Shown only for the child it was opened for (a switch in between renders the lists, never the other child's detail).
  const shown = detail && child && detail.childId === child.id ? detail : null
  const childId = child?.id
  const open = useCallback((target: Target) => childId && setDetail({ ...target, childId }), [childId])

  // The body owns the screen once a child is in: its circulars are a virtualised list with the title above them.
  if (status === 'ready' && child)
    return (
      <InboxBody
        child={child}
        tab={tab}
        setTab={setTab}
        detail={shown}
        open={open}
        back={back}
        calendar={calendar}
        setCalendar={setCalendar}
      />
    )
  return (
    <PScreen header={<ParentHeader />}>
      <InboxTitle />
      <Loadable status={status} retry={retry}>
        <InboxEmpty title={t('noChildren.title')} description={t('noChildren.description')} />
      </Loadable>
    </PScreen>
  )
}

const circularId = (c: ApiInboxCircular) => c.id

/** The export's title block: a label-md line ("11 circulars · 4 unread · Updated 2:00 PM") over "Inbox" in display. */
function InboxTitle({ caption }: { caption?: string }) {
  const t = useT('parentInbox')
  return (
    <View style={styles.title}>
      {caption ? (
        <PText variant="label" tone="variant" tabular>
          {caption}
        </PText>
      ) : null}
      <PText variant="display" accessibilityRole="header">
        {t('title')}
      </PText>
    </View>
  )
}

interface BodyProps {
  child: Child
  tab: InboxTab
  setTab: (tab: InboxTab) => void
  detail: Detail
  open: (target: Target) => void
  back: () => void
  calendar: CalendarView
  setCalendar: (view: CalendarView) => void
}

function InboxBody({ child, tab, setTab, detail, open, back, calendar, setCalendar }: BodyProps) {
  const t = useT('parentInbox')
  const auth = useT('auth')
  const today = useToday()
  const circulars = useCirculars()
  const queries = useParentQueries()
  const mine = circularsFor(circulars.data, child.id)
  const unread = mine.filter((c) => c.unread).length
  const openQueries = queriesFor(queries.data, child.id).filter((q) => q.status !== 'resolved').length
  const openCircular = useCallback((id: string) => open({ kind: 'circular', id }), [open])
  const renderCircular = useCallback<ListRenderItem<ApiInboxCircular>>(
    ({ item }) => <CircularRow c={item} onOpen={openCircular} />,
    [openCircular],
  )

  const tabs = (
    <SegmentedTabs
      tabs={[
        { key: 'circulars', label: t('tab.circulars'), count: unread || undefined },
        { key: 'messages', label: t('tab.messages') },
        { key: 'queries', label: t('tab.queries'), count: openQueries || undefined },
        { key: 'calendar', label: t('tab.calendar') },
      ]}
      active={tab}
      onChange={setTab}
      // Four tabs with counts don't fit a 360 dp phone in Kannada or Telugu at a large font: the strip scrolls.
      scrollable
    />
  )

  // One ListScreen for every tab and for an open detail, so pressing a tab never remounts the header and the tab strip
  // (TalkBack keeps its focus on the tab just pressed). A year's circulars can pass 50: on that tab they are the list's
  // rows; every other tab's content sits above an empty list.
  const listing = !detail && tab === 'circulars' && circulars.status === 'success' && mine.length > 0
  // The line above the title, as the export's: the circulars' count and when they were fetched (on that tab).
  const updated = circulars.dataUpdatedAt
    ? auth('app.updatedAt', { time: formatTime(new Date(circulars.dataUpdatedAt)) })
    : ''
  // A conversation (a teacher's thread, a query) is its own screen: the composer is pinned above the keyboard, which a
  // composer inside this list's header can't be (the keyboard covered it on Android).
  if (detail && detail.kind !== 'circular') {
    const top = (
      <View style={styles.chatTop}>
        <ParentHeader />
        <InboxTitle />
      </View>
    )
    return <ChatDetail child={child} detail={detail} today={today} back={back} top={top} />
  }
  const caption =
    !detail && tab === 'circulars' && circulars.status === 'success'
      ? [mine.length > 0 ? circularsCountText(t, mine) : '', updated].filter(Boolean).join(' · ')
      : undefined
  return (
    <PListScreen
      header={<ParentHeader />}
      data={listing ? mine : NO_CIRCULARS}
      keyExtractor={circularId}
      renderItem={renderCircular}
      rowGap={pSpace.md}
      top={
        <View style={styles.stack}>
          <InboxTitle caption={caption} />
          {detail ? (
            <DetailView child={child} detail={detail} today={today} back={back} />
          ) : (
            <View style={styles.body}>
              {tabs}
              {listing ? null : tab === 'circulars' ? (
                <Loadable status={circulars.status} error={circulars.error} retry={() => void circulars.refetch()}>
                  <InboxEmpty title={t('circulars.empty.title')} description={t('circulars.empty.description')} />
                </Loadable>
              ) : tab === 'messages' ? (
                <MessagesPane child={child} today={today} onOpen={(key) => open({ kind: 'thread', key })} />
              ) : tab === 'queries' ? (
                <QueriesPane child={child} today={today} onOpen={(id) => open({ kind: 'query', id })} />
              ) : (
                <CalendarPane child={child} today={today} view={calendar} onView={setCalendar} />
              )}
            </View>
          )}
        </View>
      }
    />
  )
}

const NO_CIRCULARS: ApiInboxCircular[] = []

function MessagesPane({ child, today, onOpen }: { child: Child; today: string; onOpen: (key: string) => void }) {
  const threads = useThreads()
  return (
    <Loadable status={threads.status} error={threads.error} retry={() => void threads.refetch()}>
      <InboxUpdated at={threads.dataUpdatedAt} />
      <ThreadList threads={threadsFor(threads.data, child.id)} today={today} onOpen={onOpen} />
    </Loadable>
  )
}

function QueriesPane({ child, today, onOpen }: { child: Child; today: string; onOpen: (id: string) => void }) {
  const queries = useParentQueries()
  const [raising, setRaising] = useState(false)
  return (
    <Loadable status={queries.status} error={queries.error} retry={() => void queries.refetch()}>
      <InboxUpdated at={queries.dataUpdatedAt} />
      <QueryList
        queries={queriesFor(queries.data, child.id)}
        today={today}
        onOpen={onOpen}
        onRaise={() => setRaising(true)}
      />
      <RaiseQuerySheet
        visible={raising}
        child={child}
        onClose={() => setRaising(false)}
        onRaised={(q) => {
          setRaising(false)
          onOpen(q.id)
        }}
      />
    </Loadable>
  )
}

function CalendarPane({
  child,
  today,
  view,
  onView,
}: {
  child: Child
  today: string
  view: CalendarView
  onView: (view: CalendarView) => void
}) {
  const calendar = useCalendar(today)
  const ptms = useFamilyPtms()
  return (
    <Loadable status={calendar.status} error={calendar.error} retry={() => void calendar.refetch()}>
      <InboxUpdated at={calendar.dataUpdatedAt} />
      <CalendarTab
        entries={calendar.data ?? []}
        ptms={ptms.data}
        child={child}
        today={today}
        view={view}
        onView={onView}
      />
    </Loadable>
  )
}

function DetailView({
  child,
  detail,
  today,
  back,
}: {
  child: Child
  detail: NonNullable<Detail>
  today: string
  back: () => void
}) {
  const circulars = useCirculars()
  const markRead = useMarkCircularRead()
  const toast = useToast()
  const errorText = useWriteError()

  // Looked up among this child's circulars only: one that isn't theirs shows nothing of it.
  const circular =
    detail.kind === 'circular' ? circularsFor(circulars.data, child.id).find((c) => c.id === detail.id) : undefined
  // Opening a circular reads it, once per opening (a refused read leaves it unread, not retried in a loop).
  const tried = useRef<string | null>(null)
  useEffect(() => {
    if (!circular?.unread || tried.current === circular.id) return
    tried.current = circular.id
    markRead(circular.id).catch((error: unknown) => toast.show(errorText(error), 'error'))
  }, [circular, markRead, toast, errorText])

  if (detail.kind === 'circular') {
    return (
      <Loadable status={circulars.status} error={circulars.error} retry={() => void circulars.refetch()}>
        {circular ? (
          <InboxCircular circular={circular} child={child} today={today} onBack={back} />
        ) : (
          <Gone onBack={back} />
        )}
      </Loadable>
    )
  }
  // Threads and queries open in ChatDetail.
  return null
}

/**
 * A teacher's thread or a query, on the conversation screen (a fixed bar with Back over the bubbles: no Inbox title
 * there); while it loads, or if it's gone, the Inbox's own screen under `top`.
 */
function ChatDetail({
  child,
  detail,
  today,
  back,
  top,
}: {
  child: Child
  detail: NonNullable<Detail>
  today: string
  back: () => void
  top: ReactNode
}) {
  const threads = useThreads()
  const queries = useParentQueries()
  const thread =
    detail.kind === 'thread' ? threadsFor(threads.data, child.id).find((th) => threadKey(th) === detail.key) : undefined
  const query = detail.kind === 'query' ? queriesFor(queries.data, child.id).find((q) => q.id === detail.id) : undefined
  if (thread) {
    return (
      <ThreadView thread={thread} canMessageNow={threads.data?.canMessageNow ?? false} today={today} onBack={back} />
    )
  }
  if (query) return <QueryView query={query} today={today} onBack={back} />
  const source = detail.kind === 'thread' ? threads : queries
  return (
    <PScreen header={top}>
      <Loadable status={source.status} error={source.error} retry={() => void source.refetch()}>
        <Gone onBack={back} />
      </Loadable>
    </PScreen>
  )
}

/** A link to something this family can't see (or that's gone): back to the list. */
function Gone({ onBack }: { onBack: () => void }) {
  const t = useT('parentInbox')
  return (
    <View style={styles.body}>
      <InboxBack onBack={onBack} />
      <InboxEmpty title={t('native.inbox.gone')} />
    </View>
  )
}

const styles = StyleSheet.create({
  title: { gap: pSpace.xs, paddingTop: pSpace.xs },
  body: { gap: pSpace.xl },
  stack: { gap: pSpace.xl },
  chatTop: { gap: pSpace.lg },
})
