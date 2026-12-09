// The school calendar as a month agenda (the web's CalendarTab, phone-shaped: its agenda column with month switching),
// with event colours from CALENDAR_EVENT_TONE and PTM slot booking for the selected child.
import { ChevronLeft, ChevronRight } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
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
import { colors, modules, radii, sizes } from '../../theme'
import { Button, EmptyState, Text, useRoleAccent } from '../../ui'
import { Pill } from './bits'
import { PtmSheet } from './PtmSheet'
import type { ApiFamilyPtm } from '@shared/threads'

/** The colours of an event type: its module's colour and tint, or neutral grey for a holiday. */
export function eventColours(type: CalendarEventType): { fg: string; bg: string; dot: string } {
  const tone = CALENDAR_EVENT_TONE[type]
  if (tone === 'neutral') return { fg: colors.ink2, bg: colors.paper2, dot: colors.ink3 }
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
  const accent = useRoleAccent()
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
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('calendar.prevMonth')}
          accessibilityState={{ disabled: month <= first }}
          disabled={month <= first}
          onPress={() => setMonth(shiftMonth(month, -1))}
          hitSlop={sizes.hitSlop}
          style={[styles.arrow, month <= first && styles.off]}
        >
          <ChevronLeft size={22} color={colors.ink2} />
        </Pressable>
        <Text variant="heading" accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.monthTitle}>
          {formatMonthYear(month, lang)}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('calendar.nextMonth')}
          accessibilityState={{ disabled: month >= last }}
          disabled={month >= last}
          onPress={() => setMonth(shiftMonth(month, 1))}
          hitSlop={sizes.hitSlop}
          style={[styles.arrow, month >= last && styles.off]}
        >
          <ChevronRight size={22} color={colors.ink2} />
        </Pressable>
      </View>
      {month !== thisMonth ? (
        <Button tone="secondary" label={t('calendar.thisMonth')} onPress={() => setMonth(thisMonth)} />
      ) : null}

      <Text variant="label" tone="ink3">
        {t('calendar.agenda')}
      </Text>
      {agenda.length === 0 ? (
        <EmptyState
          title={t('calendar.empty.title', { month: formatMonthYear(month, lang) })}
          description={t('calendar.empty.description')}
          action={
            month !== thisMonth ? { label: t('calendar.empty.action'), onPress: () => setMonth(thisMonth) } : undefined
          }
        />
      ) : (
        agenda.map(({ day, events }) => {
          const d = parseISODate(day)
          return (
            <View key={day} style={styles.day} testID={`agenda-day-${day}`}>
              <View style={[styles.dateBox, day === today && { borderColor: accent, borderWidth: 2 }]}>
                <Text variant="caption" tone="ink3">
                  {weekdayName(d.getDay(), 'short', lang)}
                </Text>
                <Text variant="heading">{String(d.getDate())}</Text>
              </View>
              <View style={styles.events}>
                {events.map((e) => {
                  const colour = eventColours(e.type)
                  const entry = e.type === 'ptm' ? ptmOf(e.id) : undefined
                  const booked = entry ? childBooking(entry.ptm, child.id) : undefined
                  return (
                    <View key={e.id} style={styles.event}>
                      <Pill label={c(`event.${e.type}`)} fg={colour.fg} bg={colour.bg} />
                      <Text variant="body" weight="semibold">
                        {e.title}
                      </Text>
                      <Text variant="caption" tone="ink3">
                        {e.endDate
                          ? t('calendar.range', {
                              from: formatDate(parseISODate(e.date), { lang }),
                              to: formatDate(parseISODate(e.endDate), { lang }),
                            })
                          : formatDate(parseISODate(e.date), { lang })}
                      </Text>
                      {entry ? (
                        booked ? (
                          <Pill
                            tone="good"
                            label={t('calendar.booked', { time: formatTime(booked.time), name: entry.teacher.name })}
                          />
                        ) : e.date >= today ? (
                          <Button label={t('calendar.bookSlot')} onPress={() => setBooking(e.id)} />
                        ) : null
                      ) : null}
                    </View>
                  )
                })}
              </View>
            </View>
          )
        })
      )}

      <View accessibilityLabel={t('calendar.legend')} style={styles.legend}>
        {CALENDAR_EVENT_TYPES.map((k) => (
          <View key={k} style={styles.legendItem}>
            <View style={[styles.swatch, { backgroundColor: eventColours(k).dot }]} />
            <Text variant="caption" tone="ink2">
              {c(`event.${k}`)}
            </Text>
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
  wrap: { gap: 12 },
  monthBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  arrow: { width: sizes.control, height: sizes.control, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.35 },
  monthTitle: { flex: 1, textAlign: 'center' },
  day: {
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  // Grows with a large font (the day's number would clip in a fixed 48 dp box).
  dateBox: {
    minWidth: 48,
    alignItems: 'center',
    paddingVertical: 4,
    paddingHorizontal: 4,
    borderRadius: radii.control,
    backgroundColor: colors.paper2,
    borderWidth: 0,
    borderColor: 'transparent',
    alignSelf: 'flex-start',
  },
  events: { flex: 1, gap: 12 },
  event: { gap: 4 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 6, paddingTop: 8 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  swatch: { width: 10, height: 10, borderRadius: 2 },
})
