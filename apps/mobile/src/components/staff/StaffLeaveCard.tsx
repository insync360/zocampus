// One staff leave request with Approve / Reject (hr.leave.decide), shared by People → Staff and the principal's Today
// ("Waiting for you"). One decision at a time (the shared useDecideStaffLeave); a request someone else decided first
// (409) says so and the lists refresh. Nobody decides their own request: it goes to the office.
import { StyleSheet, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import { halfDaysToDays, mayDecideLeave, type ApiStaffLeaveRequest } from '@shared/hr'
import { isStaleLeaveDecision, useMay, type useDecideStaffLeave } from '../../data/staff/principal-school'
import { useT } from '../../i18n'
import { Button, Card, Text, useToast } from '../../ui'
import { Pill, useWriteError } from '../inbox/bits'

export function StaffLeaveCard({
  request,
  myStaffId,
  decision: shared,
}: {
  request: ApiStaffLeaveRequest
  myStaffId: string | null
  decision: ReturnType<typeof useDecideStaffLeave>
}) {
  const t = useT('principal')
  const c = useT('common')
  const toast = useToast()
  const writeError = useWriteError()
  const mayDecide = useMay('hr.leave.decide')
  const { decide, deciding } = shared
  const range =
    request.from === request.to
      ? formatDate(parseISODate(request.from))
      : `${formatDate(parseISODate(request.from))} – ${formatDate(parseISODate(request.to))}`
  const days = halfDaysToDays(request.halfDays)
  const canAct =
    request.status === 'pending' && mayDecide && mayDecideLeave({ staffId: myStaffId }, { staffId: request.staff.id })

  async function go(decision: 'approved' | 'rejected') {
    try {
      const done = await decide(request, decision)
      // Another decision is on its way (null): this tap did nothing, so there is nothing to announce.
      if (done === null) return
      toast.show(
        decision === 'approved' ? t('waiting.leaveApproved') : t('waiting.leaveRejected'),
        decision === 'approved' ? 'success' : 'info',
      )
    } catch (error) {
      toast.show(isStaleLeaveDecision(error) ? t('native.staff.principal.alreadyDecided') : writeError(error), 'error')
    }
  }
  return (
    <Card style={styles.card}>
      <View style={styles.between}>
        <Text variant="body" weight="semibold" style={styles.flex}>
          {request.staff.name}
        </Text>
        <Pill
          tone={request.status === 'approved' ? 'good' : request.status === 'rejected' ? 'bad' : 'neutral'}
          label={c(`status.${request.status}`)}
        />
      </View>
      <Text variant="caption" tone="ink2">
        {t('native.staff.principal.leaveLine', { type: request.typeCode, range })}
        {` · ${c('days', { count: days })}`}
      </Text>
      <Text variant="caption" tone="ink3">
        {request.reason}
      </Text>
      {canAct ? (
        <View style={styles.between}>
          <View style={styles.flex}>
            <Button
              tone="secondary"
              label={t('native.staff.principal.reject', { name: request.staff.name })}
              loading={deciding === request.id}
              disabled={deciding !== null}
              onPress={() => void go('rejected')}
            />
          </View>
          <View style={styles.flex}>
            <Button
              label={t('native.staff.principal.approve', { name: request.staff.name })}
              loading={deciding === request.id}
              disabled={deciding !== null}
              onPress={() => void go('approved')}
            />
          </View>
        </View>
      ) : request.status === 'pending' &&
        mayDecide &&
        !mayDecideLeave({ staffId: myStaffId }, { staffId: request.staff.id }) ? (
        <Text variant="caption" tone="ink3">
          {t('native.staff.principal.ownRequest')}
        </Text>
      ) : null}
    </Card>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', gap: 8 },
})
