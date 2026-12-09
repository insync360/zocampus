// One paper's marks entry on the phone: a row per student (marks or Absent), the web's checks on every row, an explicit
// "Save draft", and "Submit" that asks first with the class figures. A paper that no longer takes marks shows what is
// saved, read-only, with the web's reason.
import { useFocusEffect } from 'expo-router'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BackHandler, StyleSheet, Switch, TextInput, View } from 'react-native'
import { ApiError } from '@shared/api/client'
import { formatDate, type FormatLang } from '@shared/format'
import { ABSENT_TEXT, gradeForMarks, gradeVariantFor, paperOpenForEntry, round1, type PaperMarks } from '@shared/exams'
import { Loadable } from '../Loadable'
import { Pill } from '../Pill'
import {
  isOffline,
  isPaperLocked,
  lockKind,
  newIdempotencyKey,
  rowState,
  rowsToSend,
  savedRows,
  tally,
  useMarksWrite,
  usePaperMarks,
  useReloadMarks,
  type LockKind,
  type MarksWrite,
  type RowEdit,
  type RowEdits,
} from '../../data/staff/marks'
import { draftKey, NO_EDITS, useMarksDrafts } from '../../data/staff/marksDrafts'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, fontFamily, radii, sizes } from '../../theme'
import { Button, Card, EmptyState, Sheet, Text, useToast } from '../../ui'

type TextInputInstance = { focus: () => void }
const NONE: RowEdit = { text: '', absent: false }

/** Loads the paper, then shows it. Leaving a paper with unsaved marks asks first. */
export function MarksPaper({
  paperId,
  examName,
  label,
  onBack,
}: {
  paperId: string
  examName: string
  label: string
  onBack: () => void
}) {
  const q = usePaperMarks(paperId)
  const t = useT('marks')
  const key = draftKey(paperId)
  const dirty = useMarksDrafts((s) => Object.keys(s.drafts[key] ?? NO_EDITS).length > 0)
  const [asking, setAsking] = useState(false)
  const leave = useCallback(() => (dirty ? setAsking(true) : onBack()), [dirty, onBack])
  // Android's back button leaves the paper the same way, only while this tab is in front (tabs stay mounted).
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        leave()
        return true
      })
      return () => sub.remove()
    }, [leave]),
  )
  return (
    <View style={styles.stack}>
      <Button tone="secondary" label={t('native.staff.marks.back')} onPress={leave} />
      <Loadable status={q.status} error={q.error} retry={() => void q.refetch()}>
        {q.data ? <PaperEntry key={paperId} data={q.data} paperId={paperId} examName={examName} label={label} /> : null}
      </Loadable>
      <Sheet visible={asking} onClose={() => setAsking(false)} title={t('native.staff.marks.leave.title')}>
        <View style={styles.stack}>
          <Text variant="body" tone="ink2">
            {t('native.staff.marks.leave.desc')}
          </Text>
          <Button label={t('native.staff.marks.leave.keep')} onPress={() => setAsking(false)} />
          <Button
            tone="destructive"
            label={t('native.staff.marks.leave.discard')}
            onPress={() => {
              useMarksDrafts.getState().clear(key)
              setAsking(false)
              onBack()
            }}
          />
        </View>
      </Sheet>
    </View>
  )
}

const lockText = (kind: LockKind) =>
  ({
    published: 'lock.published',
    moderated: 'lock.moderatedBy',
    approved: 'lock.approvedBy',
    submitted: 'lock.submittedBy',
    inModeration: 'lock.inModeration',
    notOpen: 'lock.notOpen',
  })[kind]

function PaperEntry({
  data,
  paperId,
  examName,
  label,
}: {
  data: PaperMarks
  paperId: string
  examName: string
  label: string
}) {
  const t = useT('marks')
  const c = useT('common')
  const toast = useToast()
  const language = usePrefs((s) => s.language)
  const write = useMarksWrite()
  const reload = useReloadMarks()
  const { paper, exam } = data
  const max = paper.maxMarks
  const open = paperOpenForEntry(exam.status, paper.status)
  const saved = useMemo(() => savedRows(data), [data])

  // The saved marks with this screen's unsaved edits over them: only the rows she touched are held, so marks saved
  // elsewhere show through. A paper that no longer takes marks shows only what is saved.
  // They live in a store keyed by paper (persisted), so leaving the screen or closing the app keeps them.
  const key = draftKey(paperId)
  const edits = useMarksDrafts((st) => st.drafts[key]) ?? NO_EDITS
  const setEdits = useCallback((next: RowEdits) => useMarksDrafts.getState().set(key, next), [key])
  const latest = () => useMarksDrafts.getState().drafts[key] ?? NO_EDITS
  const rows: RowEdits = open ? { ...saved, ...edits } : saved
  // One key per set of marks: a retry after a lost answer is the same write; any edit makes a new one.
  const keys = useRef({ save: newIdempotencyKey(), submit: newIdempotencyKey() })
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const sum = tally(data, rows)
  const dirty = Object.keys(edits).length > 0
  // A paper that was locked meanwhile keeps no draft: what is saved is what shows.
  useEffect(() => {
    if (!open && dirty) useMarksDrafts.getState().clear(key)
  }, [open, dirty, key])

  const edit = useCallback(
    (id: string, next: RowEdit) => {
      const now = useMarksDrafts.getState().drafts[key] ?? NO_EDITS
      setEdits({ ...now, [id]: next })
      keys.current = { save: newIdempotencyKey(), submit: newIdempotencyKey() }
      setNotice(null)
    },
    [key, setEdits],
  )
  // Enter on a marks field moves to the next student's.
  const inputs = useRef(new Map<string, TextInputInstance>())
  const order = data.students.map((s) => s.id)
  const orderRef = useRef(order)
  orderRef.current = order
  const focusNext = useCallback((id: string) => {
    const ids = orderRef.current
    for (let i = ids.indexOf(id) + 1; i < ids.length; i++) {
      const el = inputs.current.get(ids[i]!)
      if (el) {
        el.focus()
        return
      }
    }
  }, [])
  const register = useCallback((id: string, el: TextInputInstance | null) => {
    if (el) inputs.current.set(id, el)
    else inputs.current.delete(id)
  }, [])

  /** Drops the edits that were sent; a row changed while the write was on its way stays, still unsaved. */
  function afterSent(sent: RowEdits) {
    const keep = Object.fromEntries(
      Object.entries(latest()).filter(
        ([id, v]) => !(id in sent) || sent[id]!.text !== v.text || sent[id]!.absent !== v.absent,
      ),
    )
    setEdits(keep)
  }

  function failMessage(error: unknown): string {
    if (isOffline(error)) return t('native.staff.marks.error.offline')
    if (isPaperLocked(error)) return t('native.staff.marks.error.locked')
    if (error instanceof ApiError && error.code === 'marks_invalid') return t('native.staff.marks.error.invalid')
    return t('native.staff.marks.error.generic')
  }

  async function send(kind: MarksWrite) {
    // A second tap while the first is on its way does nothing (a ref: state would still be old for the second press).
    if (busyRef.current || !open) return
    if (sum.errors.length) {
      toast.show(t('toast.fixFirst', { count: sum.errors.length }), 'error')
      return
    }
    if (kind === 'submit' && !sum.complete) return
    busyRef.current = true
    setBusy(true)
    const sent = latest()
    try {
      await write(kind, paperId, rowsToSend(data, { ...saved, ...sent }), keys.current[kind])
      afterSent(sent)
      setConfirming(false)
      if (kind === 'submit') toast.show(t('toast.submitted'))
      else toast.show(t('toast.draftSaved'))
    } catch (error) {
      if (isPaperLocked(error)) {
        setConfirming(false)
        void reload(paperId)
      }
      const message = failMessage(error)
      setNotice(message)
      toast.show(t(kind === 'submit' ? 'toast.submitFailed' : 'toast.saveFailed'), 'error')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const lock = open ? null : lockKind(exam, paper)
  const names = new Map(data.refs.teachers.map((x) => [x.id, x.name]))
  const when = paper.submittedAt ? paper.submittedAt.replace('T', ' ') : ''
  const lockNote = lock
    ? lock === 'published' && exam.publishedOn
      ? t('lock.publishedOn', {
          date: formatDate(new Date(`${exam.publishedOn}T00:00:00`), { lang: language as FormatLang }),
        })
      : t(lockText(lock), {
          name: names.get(paper.submittedBy ?? '') ?? t('lock.theTeacher'),
          when,
          approver:
            names.get(paper.decidedBy ?? '') ??
            (paper.decidedByRole === 'admin' ? t('lock.theExamCell') : t('lock.thePrincipal')),
        })
    : null
  const sentBack = open && paper.sentBackAt ? paper.sentBackAt : null
  const examDate = formatDate(new Date(`${paper.date}T00:00:00`), { lang: language as FormatLang })
  const average = sum.stats.average

  return (
    <View style={styles.stack}>
      <View style={styles.stack}>
        <Text variant="title" accessibilityRole="header">
          {examName} · {label}
        </Text>
        <Text variant="caption" tone="ink3">
          {t('native.staff.marks.paperMeta', {
            date: examDate,
            entered: sum.entered,
            total: data.students.length,
            max,
          })}
        </Text>
        {open && dirty ? <Pill tone="warn">{t('pill.unsaved')}</Pill> : null}
        {lockNote ? (
          <Card>
            <Text variant="body" tone="ink2">
              {lockNote}
            </Text>
          </Card>
        ) : null}
        {sentBack ? (
          <Card>
            <Text variant="body" tone="ink2">
              {t('sentBack.note', {
                name: names.get(paper.sentBackBy ?? '') ?? t('lock.theExamCell'),
                when: sentBack.replace('T', ' '),
              })}
            </Text>
            {paper.sentBackReason ? (
              <Text variant="label">{t('sentBack.reason', { reason: paper.sentBackReason })}</Text>
            ) : null}
          </Card>
        ) : null}
      </View>

      <Card style={styles.stack}>
        <Text variant="caption" tone="ink3">
          {c('marks')}
        </Text>
        <Text variant="body" weight="semibold">
          {sum.complete ? t('summary.everyone') : t('summary.left', { count: sum.left })} ·{' '}
          {t('summary.absent', { count: sum.absent })}
        </Text>
        {sum.errors.length > 0 ? (
          <Text variant="label" tone="bad" accessibilityRole="alert">
            {t('summary.toFix', { count: sum.errors.length })}
          </Text>
        ) : null}
        <Text variant="caption" tone="ink3">
          {t('summary.average')}:{' '}
          {average == null
            ? t('summary.averageEmpty')
            : t('summary.averageSub', { pct: round1((average / max) * 100), count: sum.stats.present })}
        </Text>
      </Card>

      {data.students.length === 0 ? (
        <EmptyState title={t('table.empty.title')} description={t('table.empty.desc')} />
      ) : (
        <View style={styles.rows} accessibilityLabel={t('table.label', { exam: examName, label })}>
          {data.students.map((s) => (
            <StudentRow
              key={s.id}
              name={`${s.firstName} ${s.lastName}`.trim()}
              roll={s.rollNo}
              max={max}
              scheme={data.gradingScheme}
              id={s.id}
              edit={rows[s.id] ?? NONE}
              readOnly={!open}
              onChange={edit}
              register={register}
              onNext={focusNext}
            />
          ))}
        </View>
      )}

      {open ? (
        <View style={styles.stack}>
          <Text variant="caption" tone="ink3">
            {t('native.staff.marks.needsNetwork')}
          </Text>
          {notice ? (
            <Text variant="label" tone="bad" accessibilityRole="alert" accessibilityLiveRegion="polite">
              {notice}
            </Text>
          ) : null}
          <Button
            tone="secondary"
            label={t('action.saveDraft')}
            loading={busy}
            disabled={!dirty}
            onPress={() => void send('save')}
          />
          <Button
            label={t('action.submit')}
            disabled={!sum.complete || busy}
            onPress={() => {
              if (sum.errors.length) toast.show(t('toast.fixFirst', { count: sum.errors.length }), 'error')
              else setConfirming(true)
            }}
          />
        </View>
      ) : null}

      <Sheet
        visible={confirming}
        onClose={() => setConfirming(false)}
        title={t('submit.title', { exam: examName, label })}
      >
        <View style={styles.stack}>
          <Text variant="body" tone="ink2">
            {t('submit.desc')}
          </Text>
          <Text variant="body" weight="semibold">
            {t('summary.average')}: {average == null ? '—' : `${round1(average)}/${max}`}
          </Text>
          <Text variant="body">
            {t('submit.highest')}:{' '}
            {sum.stats.highest ? `${sum.stats.highest.value}/${max} · ${sum.stats.highest.names.join(', ')}` : '—'}
          </Text>
          <Text variant="body">
            {t('submit.lowest')}:{' '}
            {sum.stats.lowest ? `${sum.stats.lowest.value}/${max} · ${sum.stats.lowest.names.join(', ')}` : '—'}
          </Text>
          <Text variant="body" tone="ink2">
            {t('submit.counts', { present: sum.stats.present, absent: sum.stats.absent, total: sum.stats.total })}
          </Text>
          {notice ? (
            <Text variant="label" tone="bad" accessibilityRole="alert">
              {notice}
            </Text>
          ) : null}
          <Button label={t('submit.confirm')} loading={busy} onPress={() => void send('submit')} />
          <Button tone="secondary" label={c('back')} onPress={() => setConfirming(false)} />
        </View>
      </Sheet>
    </View>
  )
}

const StudentRow = memo(function StudentRow({
  id,
  name,
  roll,
  max,
  scheme,
  edit,
  readOnly,
  onChange,
  register,
  onNext,
}: {
  id: string
  name: string
  roll: number
  max: number
  scheme: PaperMarks['gradingScheme']
  edit: RowEdit
  readOnly: boolean
  onChange: (id: string, next: RowEdit) => void
  register: (id: string, el: TextInputInstance | null) => void
  onNext: (id: string) => void
}) {
  const t = useT('marks')
  const c = useT('common')
  const r = rowState(edit, max)
  const bad = r.state === 'error'
  const grade = r.state === 'ok' ? gradeForMarks(scheme, r.value, max) : null
  return (
    <Card style={styles.row}>
      <View style={styles.rowHead}>
        <Text variant="label" tone="ink3">
          {roll}
        </Text>
        <Text variant="body" weight="semibold" style={styles.name}>
          {name}
        </Text>
        {r.state === 'absent' ? <Pill tone="neutral">{c('att.absent')}</Pill> : null}
        {grade ? <Pill tone={gradeVariantFor(scheme, grade)}>{grade}</Pill> : null}
      </View>
      {readOnly ? (
        <Text variant="body">
          {r.state === 'ok' ? `${r.value}/${max}` : r.state === 'absent' ? '—' : t('notEntered')}
        </Text>
      ) : (
        <View style={styles.entry}>
          <TextInput
            value={edit.text}
            editable={!edit.absent}
            ref={(el) => register(id, el)}
            // "AB", "A" or "absent" typed in the field is the same as the Absent switch.
            onChangeText={(text) =>
              onChange(id, ABSENT_TEXT.test(text.trim()) ? { text: '', absent: true } : { text, absent: false })
            }
            returnKeyType="next"
            blurOnSubmit={false}
            onSubmitEditing={() => onNext(id)}
            placeholder={edit.absent ? 'AB' : undefined}
            placeholderTextColor={colors.ink3}
            keyboardType="decimal-pad"
            autoCorrect={false}
            accessibilityLabel={t('input.aria', { name, roll, max })}
            style={[styles.input, bad && styles.inputBad]}
          />
          <Text variant="body" tone="ink3">
            /{max}
          </Text>
          <View style={styles.absent}>
            <Text variant="caption" tone="ink3">
              {c('att.absent')}
            </Text>
            <Switch
              value={edit.absent}
              onValueChange={(on) => onChange(id, { text: '', absent: on })}
              accessibilityLabel={t('absent.aria', { name })}
            />
          </View>
        </View>
      )}
      {r.state === 'error' ? (
        <Text variant="caption" tone="bad" accessibilityRole="alert">
          {t(r.code === 'over_max' ? 'error.aboveMax' : 'error.range', { max })}
        </Text>
      ) : null}
    </Card>
  )
})

const styles = StyleSheet.create({
  stack: { gap: 12 },
  rows: { gap: 8 },
  row: { gap: 8, padding: 12 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flex: 1 },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: {
    minHeight: sizes.control,
    minWidth: 88,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.control,
    backgroundColor: colors.paper,
    paddingHorizontal: 12,
    fontSize: 16,
    textAlign: 'right',
    color: colors.ink,
    fontFamily: fontFamily.latin.semibold,
  },
  inputBad: { borderColor: colors.bad },
  absent: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 6 },
})
