// Marking one register (the web's MarkAttendance, phone layout). It opens with GET /attendance/registers/open, every
// student starting where prefillRegister puts them (this register's mark, approved leave as LV, the morning's absence
// or leave carried into a period register, else present). A tap cycles P → A → L; press and hold for HD and LV.
// Submit confirms with the absentee list and goes through the offline outbox with one Idempotency-Key per opening.
// A submitted register is read-only; Edit (today only, with a reason) makes a correction, also through the outbox.
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'expo-router'
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { FlatList, Pressable, StyleSheet, useWindowDimensions, View, type ListRenderItem } from 'react-native'
import { newIdempotencyKey } from '@shared/api/client'
import {
  correctionChanges,
  registerCounts,
  type ApiOpenRegister,
  type ApiRegisterStudent,
  type MarkStatus,
} from '@shared/attendance'
import { formatDate, formatDateLong, formatTime, parseISODate } from '@shared/format'
import { registerTarget, sendThroughOutbox, staffKey, usePendingWrites } from '../../data/staff/attendance'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii } from '../../theme'
import { Button, Card, Text, TextField, useToast } from '../../ui'
import { OutboxBanner } from '../OutboxBanner'
import { Pill } from '../Pill'
import { ConfirmSubmitSheet, HoldSheet, ReasonSheet } from './MarkSheets'
import { nextOnTap, reasonKey, STATUS_META } from './markStatus'

const LEAVE_REASONS: Record<string, string> = {
  Sick: 'leaveReason.sick',
  'Family function': 'leaveReason.family',
  Travel: 'leaveReason.travel',
  Other: 'leaveReason.other',
}

export const studentName = (s: Pick<ApiRegisterStudent, 'firstName' | 'lastName'>) =>
  [s.firstName, s.lastName].filter(Boolean).join(' ')

/** One register's identity on screen: a new key gives fresh marks and fresh Idempotency-Keys. */
export const markRegisterKey = (d: Pick<ApiOpenRegister, 'section' | 'date' | 'period' | 'register'>) =>
  `${d.section.id}:${d.date}:${d.period ?? 'm'}:${d.register?.id ?? 'new'}:${d.register?.corrections ?? 0}`

export interface MarkRegisterProps {
  data: ApiOpenRegister
  today: string
  canMark: boolean
  /** "Maths", when the timetable knows the period's subject. */
  subject?: string
}

export function MarkRegister({ data, today, canMark, subject }: MarkRegisterProps) {
  const t = useT('teacher')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const router = useRouter()
  const queryClient = useQueryClient()
  const pending = usePendingWrites()
  const { roster, register, section, date, period } = data

  const initial = () =>
    Object.fromEntries(data.prefill.map((p) => [p.studentId, p.status])) as Record<string, MarkStatus>
  const [statuses, setStatuses] = useState<Record<string, MarkStatus>>(initial)
  const [query, setQuery] = useState('')
  const [hold, setHold] = useState<ApiRegisterStudent | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [reasonOpen, setReasonOpen] = useState(false)
  const [reason, setReason] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  // One key per opening of the register; one per editing session for a correction. Renewed after a refusal.
  const submissionKey = useRef(newIdempotencyKey())
  const correctionKey = useRef(newIdempotencyKey())

  const submitted = register !== null
  const isToday = date === today
  const queued = pending.some((i) => i.kind === 'register' && i.target === registerTarget(section.id, date, period))
  const correctionWaiting = register ? pending.some((i) => i.kind === 'correction' && i.target === register.id) : false
  const editable = canMark && !queued && (!submitted || editing)
  const before = useMemo(() => new Map((register?.marks ?? []).map((m) => [m.studentId, m.status])), [register])
  const leaveOf = useMemo(() => new Map(data.leave.map((l) => [l.studentId, l])), [data.leave])
  const morningOf = useMemo(
    () => new Map((data.morning?.marks ?? []).map((m) => [m.studentId, m.status])),
    [data.morning],
  )

  const q = query.trim().toLowerCase()
  const rows = roster.filter(
    (s) => !q || studentName(s).toLowerCase().includes(q) || String(s.rollNo ?? '').startsWith(q),
  )
  const counts = registerCounts(roster.map((s) => statuses[s.id] ?? 'present'))
  const absentees = roster.filter((s) => statuses[s.id] === 'absent')
  const title = `${section.label}${subject ? ` · ${subject}` : ''} · ${period ? c('periodN', { n: period }) : t('dailyRegister')}`
  const marker = register
    ? register.markedAt
      ? t('mark.submittedByAt', { name: register.markedBy.name, time: formatTime(register.markedAt) })
      : t('mark.submittedBy', { name: register.markedBy.name })
    : null
  /** How a later refusal names this register to the person ("10-A · Period 6"). */
  const registerLabel = `${section.label} · ${period ? c('periodN', { n: period }) : t('dailyRegister')}`
  const refresh = () => queryClient.invalidateQueries({ queryKey: staffKey() })

  const setStatus = useCallback(
    (id: string, status: MarkStatus) => {
      if (editable) setStatuses((prev) => ({ ...prev, [id]: status }))
    },
    [editable],
  )
  const cycle = useCallback(
    (id: string) => {
      if (editable) setStatuses((prev) => ({ ...prev, [id]: nextOnTap(prev[id] ?? 'present') }))
    },
    [editable],
  )
  const openHold = useCallback(
    (s: ApiRegisterStudent) => {
      if (editable) setHold(s)
    },
    [editable],
  )

  function markAllPresent() {
    setStatuses(
      (prev) =>
        Object.fromEntries(roster.map((s) => [s.id, prev[s.id] === 'leave' ? 'leave' : 'present'])) as Record<
          string,
          MarkStatus
        >,
    )
    toast.show(t('mark.allPresentToast'), 'info')
  }

  async function submit() {
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    try {
      const sent = await sendThroughOutbox({
        kind: 'register',
        idempotencyKey: submissionKey.current,
        body: {
          sectionId: section.id,
          date,
          period,
          marks: roster.map((s) => ({ studentId: s.id, status: statuses[s.id] ?? 'present' })),
        },
        target: registerTarget(section.id, date, period),
        label: registerLabel,
      })
      setConfirmOpen(false)
      if (sent.kind === 'sent') {
        toast.show(
          absentees.length
            ? `${t('mark.done')} · ${t('mark.doneNotified', { count: absentees.length })}`
            : t('mark.done'),
        )
        await refresh()
        router.back()
      } else if (sent.kind === 'queued') {
        toast.show(t('mark.queued'), 'info')
        router.back()
      } else if (sent.kind === 'taken') {
        // Someone else's submission won: theirs stands, and the register opens read-only with their name.
        toast.show(
          t('mark.alreadySubmitted', {
            name: sent.markedBy ?? t('mark.theTeacher'),
            time: sent.markedAt ? formatTime(sent.markedAt) : '—',
          }),
          'error',
        )
        await refresh()
      } else {
        submissionKey.current = newIdempotencyKey()
        toast.show(t('mark.submitFailed'), 'error')
      }
    } catch {
      submissionKey.current = newIdempotencyKey()
      toast.show(t('mark.submitFailed'), 'error')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  async function saveCorrection() {
    // A correction always carries the reason chosen before editing (never a default).
    if (!register || !reason || inFlight.current) return
    const changes = correctionChanges(
      before,
      roster.map((s) => ({ studentId: s.id, status: statuses[s.id] ?? 'present' })),
    )
    if (!changes.length) {
      toast.show(t('mark.noChanges'), 'info')
      setEditing(false)
      setReason(null)
      return
    }
    inFlight.current = true
    setSaving(true)
    try {
      const sent = await sendThroughOutbox({
        kind: 'correction',
        idempotencyKey: correctionKey.current,
        body: { reason, marks: changes.map((ch) => ({ studentId: ch.studentId, status: ch.to })) },
        target: register.id,
        label: registerLabel,
      })
      if (sent.kind === 'sent') {
        toast.show(`${t('mark.changesSaved')} · ${t('mark.changes', { count: changes.length })}`)
        setEditing(false)
        setReason(null)
        await refresh()
      } else if (sent.kind === 'queued') {
        toast.show(t('native.staff.attendance.correctionQueued'), 'info')
        setEditing(false)
        setReason(null)
      } else {
        correctionKey.current = newIdempotencyKey()
        toast.show(t('mark.correctFailed'), 'error')
        await refresh()
      }
    } catch {
      correctionKey.current = newIdempotencyKey()
      toast.show(t('mark.correctFailed'), 'error')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  function cancelEdit() {
    setStatuses(initial())
    setEditing(false)
    setReason(null)
  }

  const banner = queued
    ? t('mark.queuedBanner')
    : correctionWaiting
      ? t('native.staff.attendance.correctionQueued')
      : editing
        ? t('mark.editingBanner', { reason: reasonKey(reason ?? '') ? t(reasonKey(reason ?? '')!) : (reason ?? '') })
        : submitted
          ? t(isToday ? 'mark.readOnlyToday' : 'mark.readOnlyPast')
          : null

  const renderRow = useCallback<ListRenderItem<ApiRegisterStudent>>(
    ({ item: s }) => {
      const leave = leaveOf.get(s.id)
      return (
        <StudentRow
          student={s}
          value={statuses[s.id] ?? 'present'}
          editable={editable}
          morningAbsent={period !== null && morningOf.get(s.id) === 'absent'}
          leaveReason={leave ? (LEAVE_REASONS[leave.reason] ? t(LEAVE_REASONS[leave.reason]!) : leave.reason) : null}
          onCycle={cycle}
          onHold={openHold}
        />
      )
    },
    [statuses, editable, period, leaveOf, morningOf, t, cycle, openHold],
  )

  // The header and footer are elements, not components, so the search field keeps its focus while the teacher types.
  const header = (
    <View style={styles.stack}>
      <View>
        <Text variant="title" accessibilityRole="header">
          {title}
        </Text>
        <Text variant="body" tone="ink2">
          {[formatDateLong(parseISODate(date), { lang }), marker].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <OutboxBanner />
      {register?.correctionList.map((corr) => (
        <Text key={corr.id} variant="caption" tone="ink2">
          {`${t('mark.correctedBy', { name: corr.by.name, time: formatTime(corr.atTime) })} · ${reasonKey(corr.reason) ? t(reasonKey(corr.reason)!) : corr.reason} · ${t('mark.changes', { count: corr.changes.length })}`}
        </Text>
      ))}
      {banner ? (
        <View
          style={[styles.banner, (queued || editing || correctionWaiting) && styles.bannerActive]}
          accessibilityRole="summary"
        >
          <Text variant="body">{banner}</Text>
        </View>
      ) : null}

      <View style={styles.pills} accessibilityLiveRegion="polite">
        <Pill tone="good">{`${c('att.present')} ${counts.present - counts.late - counts.halfday}`}</Pill>
        <Pill tone="bad">{`${c('att.absent')} ${counts.absent}`}</Pill>
        <Pill tone="warn">{`${c('att.late')} ${counts.late}`}</Pill>
        {counts.halfday ? <Pill tone="warn">{`${c('att.halfDay')} ${counts.halfday}`}</Pill> : null}
        {counts.leave ? <Pill tone="neutral">{`${c('att.leave')} ${counts.leave}`}</Pill> : null}
      </View>

      {submitted && !editing && isToday && !queued && !correctionWaiting && canMark ? (
        <Button tone="secondary" label={c('edit')} onPress={() => setReasonOpen(true)} />
      ) : null}

      <TextField label={t('mark.searchAria')} value={query} onChangeText={setQuery} autoCapitalize="none" />
      {editable ? (
        <>
          <Button tone="secondary" label={t('mark.allPresent')} onPress={markAllPresent} />
          <Text variant="caption" tone="ink3">
            {t('mark.tapHint')}
          </Text>
        </>
      ) : null}
    </View>
  )

  const footer = (
    <View style={styles.stack}>
      <Text variant="body" tone="ink2">
        {[
          c('students', { count: roster.length }),
          t('nAbsent', { count: counts.absent }),
          t('nLate', { count: counts.late }),
          counts.leave ? t('nOnLeave', { count: counts.leave }) : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
      {!submitted && !queued && canMark ? (
        <Button
          label={t('mark.submit', { count: roster.length })}
          loading={saving}
          onPress={() => setConfirmOpen(true)}
        />
      ) : editing ? (
        <View style={styles.actions}>
          <Button label={c('saveChanges')} loading={saving} onPress={() => void saveCorrection()} />
          <Button tone="secondary" label={c('cancel')} onPress={cancelEdit} />
        </View>
      ) : (
        <Button
          tone="secondary"
          label={isToday ? t('backToToday') : t('mark.backToHistory')}
          onPress={() => router.back()}
        />
      )}
    </View>
  )

  return (
    <View style={styles.fill}>
      {/* A class can pass 50 students: the rows are a virtualised list (stable keys, memoised rows). */}
      <FlatList
        testID="register-list"
        data={rows}
        keyExtractor={rowKey}
        renderItem={renderRow}
        extraData={statuses}
        initialNumToRender={15}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <Card>
            <Text variant="body" tone="ink2">
              {q ? t('mark.noMatch', { query: query.trim() }) : t('mark.noMatchAny')}
            </Text>
          </Card>
        }
        ListFooterComponent={footer}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      />

      <ConfirmSubmitSheet
        visible={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={t('mark.confirmTitle', { section: section.label })}
        description={[
          period ? c('periodN', { n: period }) : '',
          formatDate(parseISODate(date), { lang }),
          c('students', { count: roster.length }),
        ]
          .filter(Boolean)
          .join(' · ')}
        absentees={absentees}
        others={
          counts.late || counts.halfday || counts.leave
            ? t('mark.also', {
                list: [
                  t('nLate', { count: counts.late }),
                  t('nHalfDay', { count: counts.halfday }),
                  t('nOnApprovedLeave', { count: counts.leave }),
                ].join(' · '),
              })
            : null
        }
        saving={saving}
        onSubmit={() => void submit()}
      />
      <ReasonSheet
        visible={reasonOpen}
        onClose={() => setReasonOpen(false)}
        reason={reason}
        onReason={setReason}
        onStart={() => {
          setReasonOpen(false)
          correctionKey.current = newIdempotencyKey()
          setEditing(true)
        }}
      />
      <HoldSheet
        student={hold}
        value={hold ? (statuses[hold.id] ?? 'present') : null}
        onClose={() => setHold(null)}
        onPick={(s) => hold && setStatus(hold.id, s)}
      />
    </View>
  )
}

interface StudentRowProps {
  student: ApiRegisterStudent
  value: MarkStatus
  editable: boolean
  morningAbsent: boolean
  leaveReason: string | null
  onCycle: (id: string) => void
  onHold: (student: ApiRegisterStudent) => void
}

const rowKey = (s: ApiRegisterStudent) => s.id

/** How wide the roll and name want to be before the status code moves to its own line (grows with the font size). */
const NAME_BASIS = 200

/** One student: a tap cycles P → A → L, press and hold (or the "more statuses" action) offers all five. */
const StudentRow = memo(function StudentRow({
  student,
  value,
  editable,
  morningAbsent,
  leaveReason,
  onCycle,
  onHold,
}: StudentRowProps) {
  const t = useT('teacher')
  const meta = STATUS_META[value]
  const name = studentName(student)
  const { fontScale } = useWindowDimensions()
  return (
    <Pressable
      testID={`student-${student.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${t('mark.statusAria', { name })}: ${t(`mark.status.${value}`)}`}
      accessibilityState={{ disabled: !editable }}
      accessibilityHint={editable ? t('mark.tapHint') : undefined}
      accessibilityActions={
        editable ? [{ name: 'activate' }, { name: 'longpress', label: t('mark.moreStatuses') }] : undefined
      }
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'longpress') onHold(student)
        else if (e.nativeEvent.actionName === 'activate') onCycle(student.id)
      }}
      disabled={!editable}
      onPress={() => onCycle(student.id)}
      onLongPress={() => onHold(student)}
      delayLongPress={500}
      style={[styles.row, { backgroundColor: meta.tint }]}
    >
      <View style={[styles.who, { flexBasis: NAME_BASIS * Math.max(fontScale, 1) }]}>
        <Text variant="label" tone="ink2" style={styles.roll}>
          {student.rollNo ?? ''}
        </Text>
        <View style={styles.name}>
          <Text variant="body" weight="semibold">
            {name}
          </Text>
          <Text variant="caption" tone="ink3">
            {[
              t(`mark.status.${value}`),
              morningAbsent ? t('mark.absentMorning') : null,
              leaveReason ? t('mark.leaveNote', { reason: leaveReason }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>
      </View>
      <View style={[styles.code, { backgroundColor: meta.color }]}>
        <Text variant="label" tone="onAccent">
          {meta.short}
        </Text>
      </View>
    </Pressable>
  )
})

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // The screen's 16 dp gutter moves inside the list, so rows scroll to the screen's edge as they did in the ScrollView.
  list: { flex: 1, margin: -16 },
  listContent: { padding: 16, gap: 12 },
  stack: { gap: 12 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  banner: { padding: 12, borderRadius: radii.control, backgroundColor: colors.paper },
  bannerActive: { borderWidth: 1, borderColor: colors.warn },
  // With a large font the status code wraps under the name instead of being squeezed off the row.
  row: {
    minHeight: 56,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
  },
  who: { flexGrow: 1, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  roll: { minWidth: 28, textAlign: 'right' },
  name: { flex: 1 },
  code: {
    minWidth: 44,
    minHeight: 32,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  actions: { gap: 8 },
})
