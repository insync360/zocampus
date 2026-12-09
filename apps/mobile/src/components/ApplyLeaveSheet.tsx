import { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { DateField } from './DateField'
import {
  LEAVE_FUTURE_DAYS,
  LEAVE_MAX_SPAN_DAYS,
  LEAVE_PAST_DAYS,
  leaveDatesProblemKind,
  type LeaveDatesProblemKind,
} from '@shared/attendance-office'
import { formatDate, parseISODate } from '@shared/format'
import { isIsoDate, LEAVE_REASONS, schoolDaysBetween, useApplyLeave } from '../data/attendance'
import { addDays } from '../data/today'
import type { Child } from '../data/children'
import { useT } from '../i18n'
import { usePrefs } from '../store/prefs'
import { colors, radii, sizes } from '../theme'
import { Button, Sheet, Text, TextField, useRoleAccent, useToast } from '../ui'

export interface ApplyLeaveSheetProps {
  visible: boolean
  onClose: () => void
  child: Child
  /** The school's today: leave dates are checked against it. */
  today: string
  defaultFrom: string
  defaultTo?: string
}

const PROBLEM_DAYS: Record<Exclude<LeaveDatesProblemKind, 'order'>, number> = {
  span: LEAVE_MAX_SPAN_DAYS + 1,
  past: LEAVE_PAST_DAYS,
  future: LEAVE_FUTURE_DAYS,
}

/** A parent applies leave for the selected child. Needs the network: it says so when it can't send. */
export function ApplyLeaveSheet({ visible, onClose, child, today, defaultFrom, defaultTo }: ApplyLeaveSheetProps) {
  const t = useT('parentCore')
  const accent = useRoleAccent()
  const toast = useToast()
  const lang = usePrefs((s) => s.language)
  const apply = useApplyLeave(child.id)
  const { renew } = apply
  const [from, setFrom] = useState(defaultFrom)
  const [to, setTo] = useState(defaultTo ?? defaultFrom)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  // A change after a failed send is a different request: it gets its own Idempotency-Key, not the failed one's.
  const edited = failure !== null
  function edit<T>(set: (value: T) => void) {
    return (value: T) => {
      if (edited) {
        renew()
        setFailure(null)
      }
      set(value)
    }
  }

  // Each opening starts fresh, with a new Idempotency-Key.
  useEffect(() => {
    if (!visible) return
    setFrom(defaultFrom)
    setTo(defaultTo ?? defaultFrom)
    setReason('')
    setNote('')
    setSubmitted(false)
    setFailure(null)
    renew()
  }, [visible, defaultFrom, defaultTo, renew])

  const example = today
  // Only days the school accepts can be chosen.
  const minDate = addDays(today, -LEAVE_PAST_DAYS)
  const maxDate = addDays(today, LEAVE_FUTURE_DAYS)
  const fromBad = !isIsoDate(from)
  const toBad = !isIsoDate(to)
  const kind = fromBad || toBad ? null : leaveDatesProblemKind({ from, to }, today)
  const errors = {
    from: fromBad ? t('native.attendance.dateInvalid', { example }) : '',
    to: toBad
      ? t('native.attendance.dateInvalid', { example })
      : kind === 'order'
        ? t('leave.errTo')
        : kind
          ? t(`native.attendance.problem.${kind}`, { days: PROBLEM_DAYS[kind] })
          : '',
    reason: reason ? '' : t('leave.errReason'),
  }
  const days = fromBad || toBad ? 0 : schoolDaysBetween(from, to)

  async function submit() {
    setSubmitted(true)
    if (errors.from || errors.to || errors.reason) return
    const result = await apply.submit({ from, to, reason, note })
    if (!result) return
    if (result.ok) {
      onClose()
      toast.show(`${t('leave.toast')}. ${t('leave.toastWaiting', { name: t('leave.theClassTeacher') })}`)
    } else {
      setFailure(
        result.kind === 'offline'
          ? t('native.attendance.offline')
          : result.kind === 'overlap'
            ? t('native.attendance.overlap')
            : result.kind === 'invalid'
              ? t('native.attendance.rejected')
              : t('leave.failed'),
      )
    }
  }

  return (
    <Sheet visible={visible} onClose={onClose} title={t('applyLeave')}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
        <Text variant="body" tone="ink2">
          {t('leave.for', { name: child.name })}
        </Text>
        <DateField
          label={t('leave.firstDay')}
          value={from}
          onChange={edit(setFrom)}
          min={minDate}
          max={maxDate}
          error={submitted ? errors.from : null}
        />
        <DateField
          label={t('leave.lastDay')}
          value={to}
          onChange={edit(setTo)}
          min={minDate}
          max={maxDate}
          error={submitted ? errors.to : null}
        />
        {days > 0 && !errors.to ? (
          <Text variant="caption" tone="ink3">
            {from === to
              ? t('leave.days', { count: days, from: formatDate(parseISODate(from), { lang }) })
              : t('leave.daysRange', {
                  count: days,
                  from: formatDate(parseISODate(from), { lang }),
                  to: formatDate(parseISODate(to), { lang }),
                })}
          </Text>
        ) : null}

        <View style={styles.group} accessibilityRole="radiogroup">
          <Text variant="label">{t('leave.choose')}</Text>
          <View style={styles.chips}>
            {LEAVE_REASONS.map((r) => {
              const on = reason === r.value
              return (
                <Pressable
                  key={r.value}
                  accessibilityRole="radio"
                  accessibilityLabel={t(r.labelKey)}
                  accessibilityState={{ checked: on }}
                  onPress={() => edit(setReason)(r.value)}
                  style={[styles.chip, on && { backgroundColor: accent, borderColor: accent }]}
                >
                  <Text variant="label" tone={on ? 'onAccent' : 'ink'}>
                    {t(r.labelKey)}
                  </Text>
                </Pressable>
              )
            })}
          </View>
          {submitted && errors.reason ? (
            <Text variant="caption" tone="bad" accessibilityRole="alert">
              {errors.reason}
            </Text>
          ) : null}
        </View>

        <TextField
          label={t('leave.noteLabel')}
          value={note}
          onChangeText={edit(setNote)}
          maxLength={500}
          hint={t('leave.notePlaceholder')}
        />
        <Text variant="caption" tone="ink2">
          {t('leave.info')}
        </Text>

        {failure ? (
          <Text variant="body" tone="bad" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {failure}
          </Text>
        ) : null}
        <Button label={t('leave.submit')} onPress={() => void submit()} loading={apply.isPending} />
      </ScrollView>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: 16, paddingBottom: 8 },
  group: { gap: 8 },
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
