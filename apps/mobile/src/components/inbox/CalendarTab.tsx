// The school calendar as a month agenda (the web's CalendarTab, phone-shaped: its agenda column with month switching),
// with event colours from CALENDAR_EVENT_TONE and PTM slot booking for the selected child.
import { ChevronLeft, ChevronRight } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import {
  CALENDAR_EVENT_TONE,
  CALENDAR_EVENT_TYPES,
  type ApiCalendarEntry,
  type CalendarEventType,
} from '@shared/circulars'
import { formatDate, formatMonthYear, formatTime, parseISODate, weekdayName } from '@shared/format'
import type { Child } from '../../data/children'
import { agendaByDay, childBooking, ptmsFor, yearRange, type ChildPtm } from '../../data/inboxThreads'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { modules } from '../../theme'
import { GlassCard, IconButton, PButton, PText, StatusPill } from '../../ui/parent'
import { InboxEmpty } from '../parent/inboxBits'
import { PtmSheet } from './PtmSheet'
import type { ApiFamilyPtm } from '@shared/threads'

/**
 * The colours of an event type: its module's colour and tint (the calendar's one colour rule, CALENDAR_EVENT_TONE,
 * shared with the web and Home), or the parent palette's neutral for a holiday.
 */
export function eventColours(type: CalendarEventType): { fg: string; bg: string; dot: string } {
  const tone = CALENDAR_EVENT_TONE[type]
  if (tone === 'neutral') return { fg: pColors.onSurfaceVariant, bg: pColors.surfaceContainer, dot: pColors.outline }
  const m = modules[tone]
  return { fg: m.color, bg: m.tint, dot: m.color }
}

function shiftMonth(month: string, n: number): string {
  const [y = 0, m = 1] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function CalendarTab({
  entries,
  ptms,
  child,
  today,
}: {
  entries: ApiCalendarEntry[]
  ptms: ApiFamilyPtm[] | undefined
  child: Child
  today: string
}) {
  const t = useT('parentInbox')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const { from, to } = yearRange(today)
  const first = from.slice(0, 7)
  const last = to.slice(0, 7)
  const thisMonth = today.slice(0, 7)
  const [month, setMonth] = useState(thisMonth)
  const [booking, setBooking] = useState<string | null>(null)
  // The booking sheet belongs to the child it was opened for: a switch of child closes it.
  useEffect(() => setBooking(null), [child.id])

  const childPtms = ptmsFor(ptms, child)
  const ptmOf = (eventId: string): ChildPtm | undefined => childPtms.find((p) => p.ptm.eventId === eventId)
  const bookingPtm = booking ? ptmOf(booking) : undefined
  const agenda = agendaByDay(entries, month)

  return (
    <View style={styles.wrap}>
      <View style={styles.monthBar}>
        <IconButton
          icon={ChevronLeft}
          label={t('calendar.prevMonth')}
          disabled={month <= first}
          onPress={() => setMonth(shiftMonth(month, -1))}
        />
        <PText variant="headline" accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.monthTitle}>
          {formatMonthYear(month, lang)}
        </PText>
        <IconButton
          icon={ChevronRight}
          label={t('calendar.nextMonth')}
          disabled={month >= last}
          onPress={() => setMonth(shiftMonth(month, 1))}
        />
      </View>
      {month !== thisMonth ? (
        <PButton tone="secondary" label={t('calendar.thisMonth')} onPress={() => setMonth(thisMonth)} />
      ) : null}

      <PText variant="label" tone="variant">
        {t('calendar.agenda')}
      </PText>
      {agenda.length === 0 ? (
        <InboxEmpty
          title={t('calendar.empty.title', { month: formatMonthYear(month, lang) })}
          description={t('calendar.empty.description')}
          action={
            month !== thisMonth ? { label: t('calendar.empty.action'), onPress: () => setMonth(thisMonth) } : undefined
          }
        />
      ) : (
        agenda.map(({ day, events }) => {
          const d = parseISODate(day)
          const isToday = day === today
          return (
            <GlassCard key={day} padding="lg" style={styles.day} testID={`agenda-day-${day}`}>
              <View style={[styles.dateBox, isToday && styles.today]}>
                <PText
                  variant="labelSm"
                  style={{ color: isToday ? pColors.onPrimaryContainer : pColors.onSurfaceVariant }}
                >
                  {weekdayName(d.getDay(), 'short', lang)}
                </PText>
                <PText variant="headline" tabular style={{ color: isToday ? pColors.onPrimary : pColors.onSurface }}>
                  {String(d.getDate())}
                </PText>
              </View>
              <View style={styles.events}>
                {events.map((e) => {
                  const colour = eventColours(e.type)
                  const entry = e.type === 'ptm' ? ptmOf(e.id) : undefined
                  const booked = entry ? childBooking(entry.ptm, child.id) : undefined
                  return (
                    <View key={e.id} style={styles.event}>
                      <View style={[styles.pill, { backgroundColor: colour.bg }]}>
                        <View style={[styles.dot, { backgroundColor: colour.dot }]} />
                        <PText variant="labelSm" style={{ color: colour.fg }}>
                          {c(`event.${e.type}`)}
                        </PText>
                      </View>
                      <PText variant="title">{e.title}</PText>
                      <PText variant="bodySm" tone="variant">
                        {e.endDate
                          ? t('calendar.range', {
                              from: formatDate(parseISODate(e.date), { lang }),
                              to: formatDate(parseISODate(e.endDate), { lang }),
                            })
                          : formatDate(parseISODate(e.date), { lang })}
                      </PText>
                      {entry ? (
                        booked ? (
                          <StatusPill
                            tone="good"
                            dot
                            label={t('calendar.booked', { time: formatTime(booked.time), name: entry.teacher.name })}
                          />
                        ) : e.date >= today ? (
                          <PButton label={t('calendar.bookSlot')} onPress={() => setBooking(e.id)} />
                        ) : null
                      ) : null}
                    </View>
                  )
                })}
              </View>
            </GlassCard>
          )
        })
      )}

      <View accessibilityLabel={t('calendar.legend')} style={styles.legend}>
        {CALENDAR_EVENT_TYPES.map((k) => (
          <View key={k} style={styles.legendItem}>
            <View style={[styles.swatch, { backgroundColor: eventColours(k).dot }]} />
            <PText variant="labelSm" tone="variant">
              {c(`event.${k}`)}
            </PText>
          </View>
        ))}
      </View>

      {bookingPtm ? (
        <PtmSheet key={child.id} entry={bookingPtm} child={child} onClose={() => setBooking(null)} />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: pSpace.md },
  monthBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: pSpace.sm },
  monthTitle: { flex: 1, textAlign: 'center' },
  day: { flexDirection: 'row', gap: pSpace.md },
  // Grows with a large font (the day's number would clip in a fixed box).
  dateBox: {
    minWidth: 52,
    alignItems: 'center',
    paddingVertical: pSpace.sm,
    paddingHorizontal: pSpace.xs,
    borderRadius: pRadii.lg,
    backgroundColor: pColors.surfaceContainer,
    alignSelf: 'flex-start',
  },
  today: { backgroundColor: pColors.primary },
  events: { flex: 1, gap: pSpace.lg },
  event: { gap: pSpace.xs },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: pSpace.xs,
    borderRadius: pRadii.full,
    paddingHorizontal: pSpace.md,
    paddingVertical: pSpace.xs,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: pSpace.lg, rowGap: pSpace.sm, paddingTop: pSpace.sm },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  swatch: { width: 10, height: 10, borderRadius: 5 },
})
