// The Admissions tab (spec 2026-12-08 "The app's Admissions tab"): Today (visits waiting on this phone, new families
// assigned to me, follow-ups due, my visits today, New family / Record visit) and My leads (owner = me, with search).
// One ListScreen for both tabs, so pressing a tab never remounts the title and the tab strip.
import { router, type Href } from 'expo-router'
import { useCallback, useMemo, useState } from 'react'
import { View } from 'react-native'
import { ApiError } from '@shared/api/client'
import type { ApiLead, ApiVisit } from '@shared/admissions-field'
import { formatTime } from '@shared/format'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { LeadRow, WaitingVisits } from '../../../src/components/admissions/bits'
import { useToday } from '../../../src/data/inbox'
import {
  filterLeads,
  groupToday,
  useMyLeads,
  useMyVisitsToday,
  useWaitingVisits,
} from '../../../src/data/staff/admissions'
import { useStaffMe } from '../../../src/data/staff/me'
import { useT } from '../../../src/i18n'
import { Button, Card, EmptyState, ListRow, ListScreen, Tabs, Text, TextField } from '../../../src/ui'

type Tab = 'today' | 'leads'

const openLead = (id: string) =>
  router.push({ pathname: '/(staff)/admissions/[leadId]', params: { leadId: id } } as unknown as Href)
const newFamily = () => router.push('/(staff)/admissions/visit' as Href)

export default function Admissions() {
  const n = useT('native')
  const shell = useT('shell')
  const [tab, setTab] = useState<Tab>('today')
  const [query, setQuery] = useState('')
  const today = useToday()
  const me = useStaffMe()
  const leads = useMyLeads()
  const visits = useMyVisitsToday(me.data?.staffId ?? null, today)
  const waiting = useWaitingVisits()
  const items = useMemo(() => leads.data?.items ?? [], [leads.data])
  const shown = useMemo(() => filterLeads(items, query), [items, query])
  const renderItem = useCallback(
    ({ item }: { item: ApiLead }) => <LeadRow lead={item} today={today} onOpen={openLead} />,
    [today],
  )
  const listing = tab === 'leads' && leads.status === 'success'
  const moduleOff = leads.error instanceof ApiError && leads.error.code === 'module_unavailable'

  return (
    <ListScreen
      data={listing ? shown : NO_LEADS}
      keyExtractor={keyOf}
      renderItem={renderItem}
      ListEmptyComponent={
        listing ? (
          <EmptyState
            title={query.trim() ? n('admissions.searchEmpty', { q: query.trim() }) : n('admissions.leadsEmpty')}
            action={query.trim() ? undefined : { label: n('admissions.newFamily'), onPress: newFamily }}
          />
        ) : undefined
      }
      top={
        <View style={{ gap: 16 }}>
          <Text variant="title" accessibilityRole="header">
            {shell('nav.admissions')}
          </Text>
          <OutboxBanner />
          <Tabs
            tabs={[
              { key: 'today', label: n('admissions.tabToday') },
              { key: 'leads', label: n('admissions.tabLeads'), count: items.length || undefined },
            ]}
            active={tab}
            onChange={setTab}
          />
          {moduleOff ? (
            <View style={{ gap: 16 }}>
              {/* Visits saved before the school switched Admissions off stay reachable. */}
              <WaitingVisits visits={waiting} />
              <Card>
                <Text variant="body">{n('admissions.moduleOff')}</Text>
              </Card>
            </View>
          ) : tab === 'leads' ? (
            <Loadable status={leads.status} error={leads.error} retry={() => void leads.refetch()}>
              <TextField
                label={n('admissions.searchLabel')}
                hint={n('admissions.searchHint')}
                value={query}
                onChangeText={setQuery}
                autoCapitalize="none"
              />
            </Loadable>
          ) : (
            <TodayTab
              leads={items}
              status={leads.status}
              error={leads.error}
              retry={() => void leads.refetch()}
              today={today}
              visits={visits.data ?? []}
              waiting={waiting}
              onRecordVisit={() => setTab('leads')}
            />
          )}
        </View>
      }
    />
  )
}

function TodayTab(props: {
  leads: ApiLead[]
  status: 'pending' | 'success' | 'error'
  error: unknown
  retry: () => void
  today: string
  visits: ApiVisit[]
  waiting: ReturnType<typeof useWaitingVisits>
  onRecordVisit: () => void
}) {
  const n = useT('native')
  const { fresh, due } = groupToday(props.leads, props.today)
  const names = new Map(props.leads.map((l) => [l.id, l.childName]))
  return (
    <View style={{ gap: 16 }}>
      <WaitingVisits visits={props.waiting} />
      <View style={{ gap: 8 }}>
        <Button label={n('admissions.newFamily')} onPress={newFamily} />
        <Button
          label={n('admissions.recordVisit')}
          tone="secondary"
          accessibilityHint={n('admissions.recordVisitHint')}
          onPress={props.onRecordVisit}
        />
      </View>
      <Loadable status={props.status} error={props.error} retry={props.retry}>
        {!fresh.length && !due.length ? <EmptyState title={n('admissions.todayEmpty')} /> : null}
        <Section title={n('admissions.freshTitle')} leads={fresh} today={props.today} />
        <Section title={n('admissions.dueTitle')} leads={due} today={props.today} />
        <View style={{ gap: 8 }}>
          <Text variant="heading" accessibilityRole="header">
            {n('admissions.visitsTodayTitle')}
          </Text>
          {props.visits.length ? (
            props.visits.map((v) => (
              <Card key={v.id}>
                <ListRow
                  title={names.get(v.leadId) ?? n(`admissions.outcome.${v.outcome}`)}
                  subtitle={`${formatTime(new Date(v.capturedAt))} · ${n(`admissions.outcome.${v.outcome}`)}`}
                  onPress={() => openLead(v.leadId)}
                />
              </Card>
            ))
          ) : (
            <Text variant="body" tone="ink3">
              {n('admissions.noVisitsToday')}
            </Text>
          )}
        </View>
      </Loadable>
    </View>
  )
}

function Section({ title, leads, today }: { title: string; leads: ApiLead[]; today: string }) {
  if (!leads.length) return null
  return (
    <View style={{ gap: 8 }}>
      <Text variant="heading" accessibilityRole="header">
        {title}
      </Text>
      {leads.map((lead) => (
        <LeadRow key={lead.id} lead={lead} today={today} onOpen={openLead} />
      ))}
    </View>
  )
}

const keyOf = (lead: ApiLead) => lead.id
const NO_LEADS: ApiLead[] = []
