// Booking a PTM slot with the class teacher (the web's PtmBookingPanel). One booking per child and PTM; taken slots
// can't be picked. If the slot went a moment ago (409), the web's "no longer free" message shows and the slots refresh.
import { CircleCheck } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { formatDate, formatTime, parseISODate } from '@shared/format'
import type { PtmSlotStatus } from '@shared/threads'
import type { Child } from '../../data/children'
import { childBooking, childSlots, useBookPtm, type ChildPtm } from '../../data/inboxThreads'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { useToast } from '../../ui'
import { PButton, PSheet, PText } from '../../ui/parent'
import { useWriteError } from './bits'

export function PtmSheet({ entry, child, onClose }: { entry: ChildPtm; child: Child; onClose: () => void }) {
  const t = useT('parentInbox')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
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
    <PSheet visible onClose={onClose} title={t('ptm.title')}>
      {/* Scrolls inside the sheet, so a large font never pushes the slots or buttons out of reach. */}
      <ScrollView contentContainerStyle={styles.wrap}>
        <PText variant="body" tone="variant">
          {t('ptm.description', { date, name: teacher.name, class: child.sectionLabel ?? '' })}
        </PText>
        {booking ? (
          <View style={styles.booked}>
            <CircleCheck size={20} color={pColors.secondary} />
            <View style={styles.flex}>
              <PText variant="labelLg">
                {t('calendar.booked', { time: formatTime(booking.time), name: teacher.name })}
              </PText>
              <PText variant="bodySm" tone="variant">
                {t('ptm.once')}
              </PText>
            </View>
          </View>
        ) : (
          <PText variant="body" tone="variant">
            {t('ptm.intro', { minutes: ptm.slotMinutes, name: firstName })}
          </PText>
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
                  highlight && styles.picked,
                  s.status === 'taken' && styles.taken,
                  disabled && s.status === 'free' && styles.off,
                ]}
              >
                <PText
                  variant="labelLg"
                  tabular
                  style={[
                    {
                      color: highlight
                        ? pColors.onPrimary
                        : s.status === 'taken'
                          ? pColors.onSurfaceVariant
                          : pColors.onSurface,
                    },
                    s.status === 'taken' && styles.strike,
                  ]}
                >
                  {formatTime(s.time)}
                </PText>
                <PText
                  variant="labelSm"
                  style={{ color: highlight ? pColors.onPrimaryContainer : pColors.onSurfaceVariant }}
                >
                  {slotLabel(s.status, chosen)}
                </PText>
              </Pressable>
            )
          })}
        </View>
        {!booking ? (
          <PButton
            label={picked ? t('ptm.bookAt', { time: formatTime(picked) }) : t('ptm.pick')}
            onPress={() => void confirm()}
            disabled={!picked || saving}
            loading={saving}
          />
        ) : null}
        <PButton tone="secondary" label={booking ? c('close') : c('cancel')} onPress={onClose} />
      </ScrollView>
    </PSheet>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: pSpace.md },
  flex: { flex: 1 },
  booked: {
    flexDirection: 'row',
    gap: pSpace.md,
    backgroundColor: pColors.secondaryContainer,
    borderRadius: pRadii.xl,
    padding: pSpace.lg,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  // Three to a row; each grows with a large font rather than clipping.
  slot: {
    width: '31%',
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: pColors.outlineVariant,
    borderRadius: pRadii.lg,
    backgroundColor: pColors.surfaceContainerLowest,
    paddingVertical: pSpace.xs,
  },
  picked: { backgroundColor: pColors.primary, borderColor: pColors.primary },
  taken: { backgroundColor: pColors.surfaceContainer, borderColor: pColors.surfaceContainer },
  off: { opacity: 0.6 },
  strike: { textDecorationLine: 'line-through' },
})
