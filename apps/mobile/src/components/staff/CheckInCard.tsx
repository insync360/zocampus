// Today's check-in and check-out (the web's CheckInCard), through the offline outbox: offline, the check-in is saved on
// the phone and the card shows "Checked in, waiting to send"; it is sent with the same Idempotency-Key once the phone
// is back online. Checking out asks first, as on the web: the server takes one check-out a day.
import { useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { newIdempotencyKey } from '@shared/api/client'
import { formatTime } from '@shared/format'
import {
  checkInView,
  useCheckIn,
  type CheckInView,
  usePendingWrites,
  useSchoolClock,
} from '../../data/staff/attendance'
import { useT } from '../../i18n'
import { Button, Card, Sheet, Text, useToast } from '../../ui'
import { Loadable } from '../Loadable'
import { Pill } from '../Pill'

export function CheckInCard({ large = false }: { large?: boolean }) {
  const t = useT('teacher')
  const c = useT('common')
  const toast = useToast()
  const { today } = useSchoolClock()
  const { days, record, write } = useCheckIn(today)
  const pending = usePendingWrites()
  const [busy, setBusy] = useState(false)
  const [confirmOut, setConfirmOut] = useState(false)
  // One key per press that hasn't been answered: a failure renews it, so the next press is a new write.
  const keys = useRef({ checkIn: newIdempotencyKey(), checkOut: newIdempotencyKey() })

  const view: CheckInView = today ? checkInView(record, pending, today) : { state: 'out' }

  async function check(kind: 'checkIn' | 'checkOut') {
    if (busy) return
    setBusy(true)
    setConfirmOut(false)
    try {
      const sent = await write(kind, keys.current[kind])
      const done = kind === 'checkIn' ? t('today.checkedIn') : t('today.checkedOut')
      if (sent.kind === 'sent') toast.show(done)
      else if (sent.kind === 'queued') toast.show(t('mark.queued'), 'info')
      else {
        keys.current[kind] = newIdempotencyKey()
        toast.show(t(kind === 'checkIn' ? 'today.checkInFailed' : 'today.checkOutFailed'), 'error')
      }
    } catch {
      keys.current[kind] = newIdempotencyKey()
      toast.show(t(kind === 'checkIn' ? 'today.checkInFailed' : 'today.checkOutFailed'), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card style={styles.card}>
      <Loadable status={today ? days.status : 'pending'} error={days.error} retry={() => void days.refetch()}>
        {view.state === 'out' ? (
          <View style={styles.body}>
            <Text variant={large ? 'heading' : 'label'}>{t('today.notCheckedIn')}</Text>
            <Text variant="caption" tone="ink3">
              {t('today.checkInHint')}
            </Text>
            <Button label={t('today.checkIn')} loading={busy} onPress={() => void check('checkIn')} />
          </View>
        ) : view.state === 'in' ? (
          view.pending ? (
            <View style={styles.body}>
              <Text variant={large ? 'heading' : 'label'}>{t('native.staff.today.checkInWaiting')}</Text>
              <Text variant="caption" tone="ink3">
                {t('native.staff.today.timeOnArrival')}
              </Text>
            </View>
          ) : (
            <View style={styles.body}>
              <Text variant={large ? 'heading' : 'label'}>
                {t('today.checkedInAt', { time: formatTime(view.time) })}
              </Text>
              <View style={styles.pills}>
                <Pill tone={view.status === 'late' ? 'warn' : 'good'}>
                  {c(view.status === 'late' ? 'att.late' : 'att.present')}
                </Pill>
              </View>
              <Button tone="secondary" label={t('today.checkOut')} loading={busy} onPress={() => setConfirmOut(true)} />
            </View>
          )
        ) : (
          <View style={styles.body}>
            <Text variant={large ? 'heading' : 'label'}>
              {view.pending || !view.checkOut
                ? t('native.staff.today.checkOutWaiting')
                : t('today.checkedOutAt', { time: formatTime(view.checkOut) })}
            </Text>
            {view.pending ? (
              <Text variant="caption" tone="ink3">
                {t('native.staff.today.timeOnArrival')}
              </Text>
            ) : null}
            {view.checkIn ? (
              <Text variant="caption" tone="ink3">
                {t('today.checkedInSummary', { time: formatTime(view.checkIn) })}
              </Text>
            ) : null}
          </View>
        )}
      </Loadable>
      <Sheet visible={confirmOut} onClose={() => setConfirmOut(false)} title={t('today.checkOutConfirmTitle')}>
        <View style={styles.body}>
          <Text variant="body" tone="ink2">
            {view.state === 'in' && view.time
              ? t('today.checkOutConfirmDesc', { time: formatTime(view.time) })
              : t('today.checkOutConfirmDescNoTime')}
          </Text>
          <Button label={t('today.checkOut')} onPress={() => void check('checkOut')} />
          <Button tone="secondary" label={t('today.checkOutStay')} onPress={() => setConfirmOut(false)} />
        </View>
      </Sheet>
    </Card>
  )
}

const styles = StyleSheet.create({
  card: { gap: 8 },
  body: { gap: 8 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
})
