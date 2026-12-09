// Booking a PTM slot with the class teacher (the web's PtmBookingPanel). One booking per child and PTM; taken slots
// can't be picked. If the slot went a moment ago (409), the web's "no longer free" message shows and the slots refresh.
import { CircleCheck } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDate, formatTime, parseISODate } from '@shared/format'
import type { PtmSlotStatus } from '@shared/threads'
import type { Child } from '../../data/children'
import { childBooking, childSlots, useBookPtm, type ChildPtm } from '../../data/inboxThreads'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii } from '../../theme'
import { Button, Sheet, Text, useRoleAccent, useToast } from '../../ui'
import { useWriteError } from './bits'

export function PtmSheet({ entry, child, onClose }: { entry: ChildPtm; child: Child; onClose: () => void }) {
  const t = useT('parentInbox')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const accent = useRoleAccent()
  const toast = useToast()
  const errorText = useWriteError()
  const book = useBookPtm()
  const [picked, setPicked] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const { ptm, teacher } = entry
  const booking = childBooking(ptm, child.id)
  const slots = childSlots(entry, child.id)
  const date = formatDate(parseISODate(ptm.date), { lang })
  const firstName = child.name.split(' ')[0] ?? child.name

  async function confirm() {
    if (!picked || busy.current) return
    busy.current = true
    setSaving(true)
    try {
      const result = await book(entry, child.id, picked)
      if (result === 'booked') {
        toast.show(
          `${t('ptm.bookedToast')}\n${t('ptm.bookedToastDesc', { time: formatTime(picked), name: teacher.name, date })}`,
        )
        setPicked(null)
        onClose()
      } else {
        toast.show(`${t('ptm.takenToast')}\n${t('ptm.takenToastDesc')}`, 'error')
        setPicked(null)
      }
    } catch (error) {
      toast.show(`${t('ptm.bookFailed')}\n${errorText(error)}`, 'error')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const slotLabel = (s: PtmSlotStatus, chosen: boolean) =>
    s === 'mine'
      ? t('ptm.slot.mine')
      : s === 'taken'
        ? t('ptm.slot.taken')
        : chosen
          ? t('ptm.slot.selected')
          : t('ptm.slot.free')

  return (
    <Sheet visible onClose={onClose} title={t('ptm.title')}>
      <View style={styles.wrap}>
        <Text variant="body" tone="ink2">
          {t('ptm.description', { date, name: teacher.name, class: child.sectionLabel ?? '' })}
        </Text>
        {booking ? (
          <View style={styles.booked}>
            <CircleCheck size={20} color={colors.good} />
            <View style={styles.flex}>
              <Text variant="label">
                {t('calendar.booked', { time: formatTime(booking.time), name: teacher.name })}
              </Text>
              <Text variant="caption" tone="ink3">
                {t('ptm.once')}
              </Text>
            </View>
          </View>
        ) : (
          <Text variant="body" tone="ink2">
            {t('ptm.intro', { minutes: ptm.slotMinutes, name: firstName })}
          </Text>
        )}
        <View accessibilityRole="radiogroup" accessibilityLabel={t('ptm.slots')} style={styles.grid}>
          {slots.map((s) => {
            const disabled = Boolean(booking) || s.status !== 'free' || saving
            const chosen = picked === s.time
            const highlight = chosen || s.status === 'mine'
            return (
              <Pressable
                key={s.time}
                accessibilityRole="radio"
                accessibilityLabel={`${formatTime(s.time)}, ${slotLabel(s.status, chosen)}`}
                accessibilityState={{ checked: highlight, disabled }}
                disabled={disabled}
                onPress={() => setPicked(s.time)}
                style={[
                  styles.slot,
                  highlight && { borderColor: accent, backgroundColor: colors.paper2, borderWidth: 2 },
                  s.status === 'taken' && styles.taken,
                  disabled && s.status === 'free' && styles.off,
                ]}
              >
                <Text
                  variant="label"
                  tone={highlight ? 'accent' : s.status === 'taken' ? 'ink3' : 'ink'}
                  accent={accent}
                  style={s.status === 'taken' ? styles.strike : undefined}
                >
                  {formatTime(s.time)}
                </Text>
                <Text variant="caption" tone="ink3">
                  {slotLabel(s.status, chosen)}
                </Text>
              </Pressable>
            )
          })}
        </View>
        {!booking ? (
          <Button
            label={picked ? t('ptm.bookAt', { time: formatTime(picked) }) : t('ptm.pick')}
            onPress={() => void confirm()}
            disabled={!picked || saving}
            loading={saving}
          />
        ) : null}
        <Button tone="secondary" label={booking ? c('close') : c('cancel')} onPress={onClose} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  flex: { flex: 1 },
  booked: { flexDirection: 'row', gap: 10, backgroundColor: colors.paper2, borderRadius: radii.card, padding: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slot: {
    width: '31%',
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.control,
    paddingVertical: 4,
  },
  taken: { backgroundColor: colors.paper2 },
  off: { opacity: 0.6 },
  strike: { textDecorationLine: 'line-through' },
})
