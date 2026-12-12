import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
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
import { pColors, pRadii, pSpace } from '../parentTheme'
import { useToast } from '../ui'
import { Chip, iconFor, PButton, PSheet, PText } from '../ui/parent'
import { PDateField } from './parent/attendanceDateField'
import { PNoteField } from './parent/attendanceNoteField'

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

/**
 * A parent applies leave for the selected child (apply_leave, as a bottom sheet): the reason as chips, the two dates as
 * pills, a note for the class teacher, and Submit. Needs the network: it says so when it can't send.
 */
export function ApplyLeaveSheet({ visible, onClose, child, today, defaultFrom, defaultTo }: ApplyLeaveSheetProps) {
  const t = useT('parentCore')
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

  const Calendar = iconFor('calendar_today')
  const Event = iconFor('event')
  return (
    <PSheet visible={visible} onClose={onClose} title={t('applyLeave')}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
        {/* The export's student pills: here the child the sheet was opened for (switch child from the header). */}
        <View style={styles.student}>
          <PText variant="labelLg" tone="onPrimary">
            {t('leave.for', { name: child.name })}
          </PText>
        </View>

        <View style={styles.group} accessibilityRole="radiogroup" accessibilityLabel={t('leave.choose')}>
          <PText variant="label">{t('leave.choose')}</PText>
          <View style={styles.chips}>
            {LEAVE_REASONS.map((r) => (
              <Chip
                key={r.value}
                role="radio"
                selectedTone="secondary"
                label={t(r.labelKey)}
                selected={reason === r.value}
                onPress={() => edit(setReason)(r.value)}
              />
            ))}
          </View>
          {submitted && errors.reason ? (
            <PText variant="bodySm" tone="error" accessibilityRole="alert">
              {errors.reason}
            </PText>
          ) : null}
        </View>

        <View style={styles.group}>
          <View style={styles.dates}>
            <PDateField
              label={t('leave.firstDay')}
              icon={Calendar}
              value={from}
              onChange={edit(setFrom)}
              min={minDate}
              max={maxDate}
              error={submitted ? errors.from : null}
            />
            <PDateField
              label={t('leave.lastDay')}
              icon={Event}
              value={to}
              onChange={edit(setTo)}
              min={minDate}
              max={maxDate}
              error={submitted ? errors.to : null}
            />
          </View>
          {days > 0 && !errors.to ? (
            <PText variant="bodySm" tone="variant">
              {from === to
                ? t('leave.days', { count: days, from: formatDate(parseISODate(from), { lang }) })
                : t('leave.daysRange', {
                    count: days,
                    from: formatDate(parseISODate(from), { lang }),
                    to: formatDate(parseISODate(to), { lang }),
                  })}
            </PText>
          ) : null}
        </View>

        <PNoteField
          label={t('leave.noteLabel')}
          value={note}
          onChangeText={edit(setNote)}
          maxLength={500}
          hint={t('leave.notePlaceholder')}
        />
        <PText variant="bodySm" tone="variant">
          {t('leave.info')}
        </PText>

        {failure ? (
          <PText variant="body" tone="error" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {failure}
          </PText>
        ) : null}
        <PButton label={t('leave.submit')} onPress={() => void submit()} loading={apply.isPending} />
      </ScrollView>
    </PSheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: pSpace.xl, paddingBottom: pSpace.sm },
  group: { gap: pSpace.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  dates: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  student: {
    alignSelf: 'flex-start',
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: pSpace.lg,
    paddingVertical: pSpace.sm,
    borderRadius: pRadii.full,
    backgroundColor: pColors.primary,
  },
})
