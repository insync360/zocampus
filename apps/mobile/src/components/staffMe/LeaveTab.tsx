import { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import { halfDaysToDays, type ApiMyLeave, type ApiStaffLeaveRequest } from '@shared/hr'
import type { StatusKey } from '@shared/types/status'
import { addDays } from '../../data/today'
import {
  canCancelLeave,
  draftDays,
  leaveApplyProblem,
  leaveOptions,
  pendingDays,
  useApplyStaffLeave,
  useCancelStaffLeave,
} from '../../data/staff/me-hr'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii, sizes } from '../../theme'
import { Button, Card, EmptyState, Sheet, Text, TextField, useRoleAccent, useToast } from '../../ui'
import { DateField } from '../DateField'
import { StatusPill, useFailureText, useTypeName } from './shared'

const TONE: Record<ApiStaffLeaveRequest['status'], StatusKey> = {
  pending: 'warn',
  approved: 'good',
  rejected: 'bad',
  cancelled: 'neutral',
}

function useDays() {
  const me = useT('me')
  return (days: number) => me('native.staff.me.days', { count: days })
}

function useRange() {
  const me = useT('me')
  const lang = usePrefs((s) => s.language)
  return (from: string, to: string) => {
    const a = formatDate(parseISODate(from), { lang })
    return from === to ? a : me('native.staff.me.leave.range', { from: a, to: formatDate(parseISODate(to), { lang }) })
  }
}

/** Balances, "Apply leave" and the person's requests; a request they may cancel has "Cancel request". */
export function LeaveTab({ my }: { my: ApiMyLeave }) {
  const me = useT('me')
  const common = useT('common')
  const toast = useToast()
  const typeName = useTypeName()
  const daysText = useDays()
  const range = useRange()
  const failureText = useFailureText()
  const cancel = useCancelStaffLeave()
  const [applying, setApplying] = useState(false)
  const [cancelling, setCancelling] = useState<ApiStaffLeaveRequest | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  const statusLabel = (r: ApiStaffLeaveRequest) =>
    r.status === 'pending'
      ? me('native.staff.me.leave.status.pending')
      : r.status === 'approved'
        ? common('status.approved')
        : r.status === 'rejected'
          ? common('status.rejected')
          : common('status.cancelled')

  async function confirmCancel() {
    if (!cancelling) return
    const result = await cancel.cancel(cancelling.id)
    if (result.ok) {
      setCancelling(null)
      setFailure(null)
      toast.show(me('leave.cancelled'))
    } else setFailure(failureText(result.failure))
  }

  const quota = my.types.filter((t) => t.quotaHalfDays !== null)
  return (
    <View style={styles.stack}>
      <View style={styles.tiles}>
        {quota.map((type) => {
          const b = my.balances.find((x) => x.typeCode === type.code)
          const pending = pendingDays(my, type.code)
          return (
            <Card key={type.code} style={styles.tile}>
              <Text variant="caption" tone="ink3">
                {me('leave.tile', { name: typeName(type.code, type.name), type: type.code })}
              </Text>
              <Text variant="heading">
                {b ? `${halfDaysToDays(b.availableHalfDays)}/${halfDaysToDays(b.entitledHalfDays)}` : '—'}
              </Text>
              <Text variant="caption" tone="ink2">
                {pending ? me('leave.waiting', { days: daysText(pending) }) : me('leave.daysLeft')}
              </Text>
            </Card>
          )
        })}
      </View>
      <Button label={me('leave.apply')} onPress={() => setApplying(true)} />

      {my.requests.length === 0 ? (
        <EmptyState title={me('leave.empty.title')} description={me('leave.empty.desc')} />
      ) : (
        my.requests.map((r) => (
          <Card key={r.id} style={{ gap: 6 }}>
            <View style={styles.between}>
              <Text variant="body" weight="semibold">
                {`${typeName(r.typeCode, r.typeCode)} · ${range(r.from, r.to)}`}
              </Text>
              <StatusPill tone={TONE[r.status]} label={statusLabel(r)} />
            </View>
            <Text variant="caption" tone="ink2">
              {daysText(halfDaysToDays(r.halfDays))}
              {r.halfDay ? ` · ${common('att.halfDay')}` : ''}
            </Text>
            <Text variant="body" tone="ink2">
              {r.reason}
            </Text>
            {r.decisionNote ? (
              <Text variant="caption" tone="ink3">
                {r.decisionNote}
              </Text>
            ) : null}
            {canCancelLeave(my, r) ? (
              <Button
                tone="secondary"
                label={me('leave.cancel.confirm')}
                accessibilityHint={me('leave.cancel.aria', { type: r.typeCode, range: range(r.from, r.to) })}
                onPress={() => {
                  setFailure(null)
                  setCancelling(r)
                }}
              />
            ) : null}
          </Card>
        ))
      )}

      <ApplyLeaveSheet visible={applying} onClose={() => setApplying(false)} my={my} />

      <Sheet visible={cancelling !== null} onClose={() => setCancelling(null)} title={me('leave.cancel.title')}>
        <View style={styles.stack}>
          {cancelling ? (
            <Text variant="body" tone="ink2">
              {me('leave.cancel.desc', {
                type: cancelling.typeCode,
                range: range(cancelling.from, cancelling.to),
                days: daysText(halfDaysToDays(cancelling.halfDays)),
              })}
            </Text>
          ) : null}
          {failure ? (
            <Text variant="body" tone="bad" accessibilityRole="alert">
              {failure}
            </Text>
          ) : null}
          <Button
            tone="destructive"
            label={me('leave.cancel.confirm')}
            loading={cancel.isPending}
            onPress={() => void confirmCancel()}
          />
          <Button tone="secondary" label={me('leave.cancel.keep')} onPress={() => setCancelling(null)} />
        </View>
      </Sheet>
    </View>
  )
}

function ApplyLeaveSheet({ visible, onClose, my }: { visible: boolean; onClose: () => void; my: ApiMyLeave }) {
  const me = useT('me')
  const common = useT('common')
  const accent = useRoleAccent()
  const toast = useToast()
  const typeName = useTypeName()
  const daysText = useDays()
  const range = useRange()
  const failureText = useFailureText()
  const apply = useApplyStaffLeave()
  const { renew } = apply
  const today = my.today
  const options = leaveOptions(my)
  const maxDate = my.year && my.year.endsOn >= today ? my.year.endsOn : addDays(today, 365)
  const tomorrow = addDays(today, 1) <= maxDate ? addDays(today, 1) : today

  const [typeCode, setTypeCode] = useState(options[0]?.code ?? 'CL')
  const [halfDay, setHalfDay] = useState(false)
  const [from, setFrom] = useState(tomorrow)
  const [to, setTo] = useState(tomorrow)
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  // Each opening starts fresh, with a new Idempotency-Key.
  useEffect(() => {
    if (!visible) return
    setTypeCode(options[0]?.code ?? 'CL')
    setHalfDay(false)
    setFrom(tomorrow)
    setTo(tomorrow)
    setReason('')
    setTried(false)
    setFailure(null)
    renew()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  // A change after a failed send is a different request: it gets its own key, not the failed one's.
  function edit<T>(set: (value: T) => void) {
    return (value: T) => {
      if (failure !== null) {
        renew()
        setFailure(null)
      }
      set(value)
    }
  }

  const draft = { typeCode, from, to: halfDay ? from : to, halfDay }
  const problem = leaveApplyProblem(my, draft)
  const problemText =
    problem === null
      ? null
      : typeof problem === 'string'
        ? me(`native.staff.me.problem.${problem}`)
        : me('native.staff.me.problem.balance', { left: problem.balance, type: typeCode })
  const days = draftDays(my, draft)
  const reasonError = tried && !reason.trim() ? me('leave.err.reason') : null

  async function submit() {
    setTried(true)
    if (problem || !reason.trim()) return
    const result = await apply.submit({ ...draft, reason: reason.trim() })
    if (!result) return
    if (result.ok) {
      onClose()
      toast.show(
        `${me('leave.toast')}. ${me('leave.toastDesc', { type: typeCode, range: range(draft.from, draft.to), days: daysText(days) })}`,
      )
    } else setFailure(failureText(result.failure))
  }

  return (
    <Sheet visible={visible} onClose={onClose} title={me('leave.apply')}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.stack}>
        <View style={{ gap: 8 }} accessibilityRole="radiogroup">
          <Text variant="label">{me('leave.type')}</Text>
          <View style={styles.chips}>
            {options.map((o) => {
              const type = my.types.find((t) => t.code === o.code)
              const name = typeName(o.code, type?.name ?? o.name)
              const label =
                o.left === null
                  ? me('leave.optionUnpaid', { name, type: o.code })
                  : me('leave.option', { name, type: o.code, left: o.left })
              const on = o.code === typeCode
              return (
                <Pressable
                  key={o.code}
                  accessibilityRole="radio"
                  accessibilityLabel={label}
                  accessibilityState={{ checked: on }}
                  onPress={() => edit(setTypeCode)(o.code)}
                  style={[styles.chip, on && { backgroundColor: accent, borderColor: accent }]}
                >
                  <Text variant="label" tone={on ? 'onAccent' : 'ink'}>
                    {label}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>

        <View style={styles.between}>
          <View style={{ flex: 1 }}>
            <Text variant="label">{common('att.halfDay')}</Text>
            <Text variant="caption" tone="ink3">
              {me('leave.halfNote')}
            </Text>
          </View>
          <Switch accessibilityLabel={common('att.halfDay')} value={halfDay} onValueChange={edit(setHalfDay)} />
        </View>

        <DateField
          label={me('leave.from')}
          value={from}
          onChange={edit((v: string) => {
            setFrom(v)
            if (to < v) setTo(v)
          })}
          min={today}
          max={maxDate}
        />
        {halfDay ? null : (
          <DateField
            label={me('leave.to')}
            value={to < from ? from : to}
            onChange={edit(setTo)}
            min={from}
            max={maxDate}
          />
        )}

        {problemText ? (
          <Text variant="caption" tone="bad" accessibilityRole="alert">
            {problemText}
          </Text>
        ) : (
          <Text variant="caption" tone="ink3">
            {daysText(days)} · {range(draft.from, draft.to)}
          </Text>
        )}

        <TextField
          label={common('reason')}
          value={reason}
          onChangeText={edit(setReason)}
          maxLength={500}
          hint={me('leave.placeholder')}
          error={reasonError}
        />

        {failure ? (
          <Text variant="body" tone="bad" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {failure}
          </Text>
        ) : null}
        <Button label={me('leave.apply')} loading={apply.isPending} onPress={() => void submit()} />
      </ScrollView>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  stack: { gap: 16, paddingBottom: 8 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: { flexGrow: 1, flexBasis: '45%', gap: 4 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
})
