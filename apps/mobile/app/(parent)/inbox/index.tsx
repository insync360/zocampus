// The parent Inbox: Circulars | Messages | My queries | Calendar for the selected child (the web's ParentInbox; no
// Gallery, Ruling R1). `tab` picks the tab and `id` opens a circular (a notification's link, through routeForLink).
//
// A circular, a conversation or a query opens in place of the list, inside this tab (Back, or Android's back button,
// returns to the list). Separate routes under (parent) would each become a tab of their own in the tab bar.
import { useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { ChildSwitcher } from '../../../src/components/ChildSwitcher'
import { CalendarTab } from '../../../src/components/inbox/CalendarTab'
import { CircularDetail } from '../../../src/components/inbox/CircularDetail'
import { CircularsList } from '../../../src/components/inbox/CircularsTab'
import { ThreadList, ThreadView } from '../../../src/components/inbox/MessagesTab'
import { QueryList, QueryView, RaiseQuerySheet } from '../../../src/components/inbox/QueriesTab'
import { BackRow, useWriteError } from '../../../src/components/inbox/bits'
import { Loadable } from '../../../src/components/Loadable'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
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
import { EmptyState, Screen, Tabs, Text, useToast } from '../../../src/ui'

const INBOX_TABS = ['circulars', 'messages', 'queries', 'calendar'] as const
type InboxTab = (typeof INBOX_TABS)[number]

/** What is open in place of the lists, and for which child: a detail opened for one child never shows under another. */
type Target = { kind: 'circular'; id: string } | { kind: 'thread'; key: string } | { kind: 'query'; id: string }
type Detail = (Target & { childId: string }) | null

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
const tabOf = (v: string | undefined): InboxTab | null => (INBOX_TABS as readonly string[]).includes(v ?? '') ? (v as InboxTab) : null

export default function ParentInbox() {
  const t = useT('parentInbox')
  const params = useLocalSearchParams<{ tab?: string | string[]; id?: string | string[] }>()
  const linkTab = tabOf(one(params.tab))
  const linkId = one(params.id)
  const { children, status, retry } = useChildren()
  const { child, select } = useSelectedChild()
  const circulars = useCirculars()
  const [tab, setTab] = useState<InboxTab>(linkTab ?? 'circulars')
  const [detail, setDetail] = useState<Detail>(null)
  // A circular named by a link, until the family's circulars are in to say whose it is.
  const [linked, setLinked] = useState<string | null>(linkId && (linkTab ?? 'circulars') === 'circulars' ? linkId : null)

  // A link that arrives while the Inbox is open (another notification tapped) moves it.
  useEffect(() => {
    if (!linkTab && !linkId) return
    setTab(linkTab ?? 'circulars')
    setDetail(null)
    setLinked(linkId && (linkTab ?? 'circulars') === 'circulars' ? linkId : null)
  }, [linkTab, linkId])

  // A linked circular opens under the child it is for: the selected child if it's theirs, else the first of the
  // parent's other children it went to (that child is selected first). Anything else is "no longer in your Inbox".
  useEffect(() => {
    if (!linked || !child || !circulars.data) return
    const found = circulars.data.entries.find((c) => c.id === linked)
    const owner = found?.studentIds.includes(child.id) ? child.id : found?.studentIds.find((id) => children.some((k) => k.id === id))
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

  return (
    <Screen>
      <View style={styles.header}>
        <Text variant="title" accessibilityRole="header" style={styles.title}>
          {t('title')}
        </Text>
        <ChildSwitcher />
      </View>
      <Loadable status={status} retry={retry}>
        {child ? (
          <InboxBody
            child={child}
            tab={tab}
            setTab={setTab}
            detail={shown}
            open={(target) => setDetail({ ...target, childId: child.id })}
            back={back}
          />
        ) : (
          <EmptyState title={t('noChildren.title')} description={t('noChildren.description')} />
        )}
      </Loadable>
    </Screen>
  )
}

interface BodyProps {
  child: Child
  tab: InboxTab
  setTab: (tab: InboxTab) => void
  detail: Detail
  open: (target: Target) => void
  back: () => void
}

function InboxBody({ child, tab, setTab, detail, open, back }: BodyProps) {
  const t = useT('parentInbox')
  const today = useToday()
  const circulars = useCirculars()
  const queries = useParentQueries()
  const mine = circularsFor(circulars.data, child.id)
  const unread = mine.filter((c) => c.unread).length
  const openQueries = queriesFor(queries.data, child.id).filter((q) => q.status !== 'resolved').length

  if (detail) return <DetailView child={child} detail={detail} today={today} back={back} />

  return (
    <View style={styles.body}>
      <Text variant="caption" tone="ink3">
        {t('subtitle', { name: child.name, class: child.sectionLabel ?? '' })}
      </Text>
      <Tabs
        tabs={[
          { key: 'circulars', label: t('tab.circulars'), count: unread || undefined },
          { key: 'messages', label: t('tab.messages') },
          { key: 'queries', label: t('tab.queries'), count: openQueries || undefined },
          { key: 'calendar', label: t('tab.calendar') },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'circulars' ? (
        <Loadable status={circulars.status} error={circulars.error} retry={() => void circulars.refetch()}>
          <UpdatedAt at={circulars.dataUpdatedAt} />
          <CircularsList items={mine} onOpen={(id) => open({ kind: 'circular', id })} />
        </Loadable>
      ) : tab === 'messages' ? (
        <MessagesPane child={child} today={today} onOpen={(key) => open({ kind: 'thread', key })} />
      ) : tab === 'queries' ? (
        <QueriesPane child={child} today={today} onOpen={(id) => open({ kind: 'query', id })} />
      ) : (
        <CalendarPane child={child} today={today} />
      )}
    </View>
  )
}

function MessagesPane({ child, today, onOpen }: { child: Child; today: string; onOpen: (key: string) => void }) {
  const threads = useThreads()
  return (
    <Loadable status={threads.status} error={threads.error} retry={() => void threads.refetch()}>
      <UpdatedAt at={threads.dataUpdatedAt} />
      <ThreadList threads={threadsFor(threads.data, child.id)} today={today} onOpen={onOpen} />
    </Loadable>
  )
}

function QueriesPane({ child, today, onOpen }: { child: Child; today: string; onOpen: (id: string) => void }) {
  const queries = useParentQueries()
  const [raising, setRaising] = useState(false)
  return (
    <Loadable status={queries.status} error={queries.error} retry={() => void queries.refetch()}>
      <UpdatedAt at={queries.dataUpdatedAt} />
      <QueryList queries={queriesFor(queries.data, child.id)} today={today} onOpen={onOpen} onRaise={() => setRaising(true)} />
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

function CalendarPane({ child, today }: { child: Child; today: string }) {
  const calendar = useCalendar(today)
  const ptms = useFamilyPtms()
  return (
    <Loadable status={calendar.status} error={calendar.error} retry={() => void calendar.refetch()}>
      <UpdatedAt at={calendar.dataUpdatedAt} />
      <CalendarTab entries={calendar.data ?? []} ptms={ptms.data} child={child} today={today} />
    </Loadable>
  )
}

function DetailView({ child, detail, today, back }: { child: Child; detail: NonNullable<Detail>; today: string; back: () => void }) {
  const circulars = useCirculars()
  const threads = useThreads()
  const queries = useParentQueries()
  const markRead = useMarkCircularRead()
  const toast = useToast()
  const errorText = useWriteError()

  // Looked up among this child's circulars only: one that isn't theirs shows nothing of it.
  const circular = detail.kind === 'circular' ? circularsFor(circulars.data, child.id).find((c) => c.id === detail.id) : undefined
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
        {circular ? <CircularDetail circular={circular} child={child} today={today} onBack={back} /> : <Gone onBack={back} />}
      </Loadable>
    )
  }
  if (detail.kind === 'thread') {
    const thread = threadsFor(threads.data, child.id).find((th) => threadKey(th) === detail.key)
    return (
      <Loadable status={threads.status} error={threads.error} retry={() => void threads.refetch()}>
        {thread ? (
          <ThreadView thread={thread} canMessageNow={threads.data?.canMessageNow ?? false} today={today} onBack={back} />
        ) : (
          <Gone onBack={back} />
        )}
      </Loadable>
    )
  }
  const query = queriesFor(queries.data, child.id).find((q) => q.id === detail.id)
  return (
    <Loadable status={queries.status} error={queries.error} retry={() => void queries.refetch()}>
      {query ? <QueryView query={query} today={today} onBack={back} /> : <Gone onBack={back} />}
    </Loadable>
  )
}

/** A link to something this family can't see (or that's gone): back to the list. */
function Gone({ onBack }: { onBack: () => void }) {
  const t = useT('parentInbox')
  return (
    <View style={styles.body}>
      <BackRow onBack={onBack} />
      <EmptyState title={t('native.inbox.gone')} />
    </View>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flexShrink: 1 },
  body: { gap: 12 },
})
