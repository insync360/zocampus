// The family's queries about the selected child (the web's QueriesTab): raise one, follow its status, read the
// school's replies and answer them. A resolved query takes no more replies.
import { useContext, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, TextInput, View } from 'react-native'
import { formatDateTime } from '@shared/format'
import {
  MAX_MESSAGE_LENGTH,
  QUERY_CATEGORIES,
  type ApiParentQuery,
  type QueryCategory,
  type QueryStatus,
} from '@shared/threads'
import type { Child } from '../../data/children'
import { istLocal, newDraft } from '../../data/inbox'
import { useRaiseQuery, useReplyToQuery } from '../../data/inboxThreads'
import { useT } from '../../i18n'
import { colors, fontFamily, radii, sizes } from '../../theme'
import { Button, EmptyState, ScriptContext, Sheet, Text, useRoleAccent, useToast } from '../../ui'
import { ChatThread, Composer } from '../Chat'
import { BackRow, Pill, useWriteError, type PillTone } from './bits'

/** Categories are stored in English; parents see them in their language. */
export const CATEGORY_KEY: Record<QueryCategory, string> = {
  Fees: 'queries.category.fees',
  Transport: 'queries.category.transport',
  Academics: 'queries.category.academics',
  Other: 'queries.category.other',
}

const STATUS: Record<QueryStatus, { tone: PillTone; labelKey: string }> = {
  open: { tone: 'warn', labelKey: 'status.open' },
  in_progress: { tone: 'neutral', labelKey: 'status.inProgress' },
  resolved: { tone: 'good', labelKey: 'status.resolved' },
}

function StatusPill({ status }: { status: QueryStatus }) {
  const c = useT('common')
  return <Pill tone={STATUS[status].tone} label={c(STATUS[status].labelKey)} />
}

export function QueryList({
  queries,
  today,
  onOpen,
  onRaise,
}: {
  queries: ApiParentQuery[]
  today: string
  onOpen: (id: string) => void
  onRaise: () => void
}) {
  const t = useT('parentInbox')
  return (
    <View style={styles.wrap}>
      <Text variant="body" tone="ink3">
        {t('queries.intro')}
      </Text>
      <Button label={t('queries.raise')} onPress={onRaise} />
      {queries.length === 0 ? (
        <EmptyState title={t('queries.empty.title')} description={t('queries.empty.description')} />
      ) : (
        <View accessibilityLabel={t('queries.tableLabel')}>
          {queries.map((q) => (
            <Pressable
              key={q.id}
              accessibilityRole="button"
              accessibilityLabel={`${q.ref}, ${t(CATEGORY_KEY[q.category])}`}
              testID={`query-${q.id}`}
              onPress={() => onOpen(q.id)}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            >
              <View style={styles.titleRow}>
                <Text variant="body" weight="semibold" style={styles.flex}>
                  {`${q.ref} · ${t(CATEGORY_KEY[q.category])}`}
                </Text>
                <StatusPill status={q.status} />
              </View>
              <Text variant="caption" tone="ink2" numberOfLines={2}>
                {q.messages[0]?.text ?? ''}
              </Text>
              <Text variant="caption" tone="ink3">
                {`${t('queries.col.updated')}: ${formatDateTime(istLocal(q.updatedAt), today)}`}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  )
}

export function QueryView({ query, today, onBack }: { query: ApiParentQuery; today: string; onBack: () => void }) {
  const t = useT('parentInbox')
  const toast = useToast()
  const errorText = useWriteError()
  const reply = useReplyToQuery()
  return (
    <View style={styles.wrap}>
      <BackRow onBack={onBack} />
      <Text variant="heading" accessibilityRole="header">
        {`${query.ref} · ${t(CATEGORY_KEY[query.category])}`}
      </Text>
      <Text variant="caption" tone="ink3">
        {t('queries.raisedMeta', {
          child: query.student.firstName,
          when: formatDateTime(istLocal(query.raisedAt), today),
        })}
      </Text>
      <StatusPill status={query.status} />
      <ChatThread
        today={today}
        items={query.messages.map((m) => ({
          id: m.id,
          mine: m.from === 'parent',
          author: m.author,
          text: m.text,
          at: istLocal(m.sentAt),
        }))}
      />
      <Composer
        sendLabel={t('queries.sendReply')}
        placeholder={t('queries.replyPlaceholder')}
        disabled={query.status === 'resolved'}
        disabledReason={t('queries.resolvedNote')}
        onSend={async (text, draft) => {
          try {
            await reply(query.id, text, draft)
            toast.show(`${t('queries.replySent')}\n${query.ref}`)
            return true
          } catch (error) {
            toast.show(`${t('queries.replyFailed')}\n${errorText(error)}`, 'error')
            return false
          }
        }}
      />
    </View>
  )
}

/** "Raise a query" for the selected child: a category and a sentence or two. One tap sends one query. */
export function RaiseQuerySheet({
  visible,
  child,
  onClose,
  onRaised,
}: {
  visible: boolean
  child: Child
  onClose: () => void
  onRaised: (query: ApiParentQuery) => void
}) {
  const t = useT('parentInbox')
  const c = useT('common')
  const toast = useToast()
  const errorText = useWriteError()
  const raise = useRaiseQuery()
  const script = useContext(ScriptContext)
  const accent = useRoleAccent()
  const [category, setCategory] = useState<QueryCategory | null>(null)
  const [text, setText] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  // This sheet's current draft (see newDraft): a new one when the category or text changes, or the sheet opens/closes.
  const draft = useRef(newDraft())

  useEffect(() => {
    draft.current = newDraft()
    if (!visible) return
    setCategory(null)
    setText('')
    setSubmitted(false)
  }, [visible])

  const errors = {
    category: category ? '' : t('queries.error.category'),
    text:
      text.trim().length < 10
        ? t('queries.error.text')
        : text.length > MAX_MESSAGE_LENGTH
          ? t('native.inbox.tooLong', { max: MAX_MESSAGE_LENGTH })
          : '',
  }

  async function submit() {
    setSubmitted(true)
    if (errors.category || errors.text || !category || busy.current) return
    busy.current = true
    setSaving(true)
    try {
      const q = await raise({ studentId: child.id, category, text, draft: draft.current })
      toast.show(`${t('queries.raised')}\n${t('queries.raisedDesc', { id: q.ref })}`)
      onRaised(q)
    } catch (error) {
      toast.show(`${t('queries.raiseFailed')}\n${errorText(error)}`, 'error')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  return (
    <Sheet visible={visible} onClose={onClose} title={t('queries.raise')}>
      <View style={styles.form}>
        <Text variant="body" tone="ink2">
          {t('queries.panelDescription')}
        </Text>
        <Text variant="label">{t('queries.col.category')}</Text>
        <View accessibilityRole="radiogroup" style={styles.chips}>
          {QUERY_CATEGORIES.map((cat) => {
            const selected = category === cat
            return (
              <Pressable
                key={cat}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                accessibilityLabel={t(CATEGORY_KEY[cat])}
                onPress={() => {
                  if (cat !== category) draft.current = newDraft()
                  setCategory(cat)
                }}
                style={[styles.chip, selected && { borderColor: accent, backgroundColor: colors.paper2 }]}
              >
                <Text variant="label" tone={selected ? 'accent' : 'ink2'} accent={accent}>
                  {t(CATEGORY_KEY[cat])}
                </Text>
              </Pressable>
            )
          })}
        </View>
        {submitted && errors.category ? (
          <Text variant="caption" tone="bad" accessibilityRole="alert">
            {errors.category}
          </Text>
        ) : null}
        <Text variant="label">{t('queries.field.message')}</Text>
        <TextInput
          accessibilityLabel={t('queries.field.message')}
          value={text}
          onChangeText={(value) => {
            setText(value)
            draft.current = newDraft()
          }}
          placeholder={t('queries.field.messagePlaceholder')}
          placeholderTextColor={colors.ink3}
          multiline
          textAlignVertical="top"
          style={[
            styles.input,
            {
              fontFamily: fontFamily[script].regular,
              borderColor: submitted && errors.text ? colors.bad : colors.line,
            },
          ]}
        />
        {submitted && errors.text ? (
          <Text variant="caption" tone="bad" accessibilityRole="alert">
            {errors.text}
          </Text>
        ) : null}
        <Button label={t('queries.submit')} onPress={() => void submit()} loading={saving} disabled={saving} />
        <Button tone="secondary" label={c('cancel')} onPress={onClose} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  flex: { flex: 1, flexShrink: 1 },
  row: {
    gap: 4,
    minHeight: sizes.control,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  pressed: { backgroundColor: colors.paper2 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  form: { gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.control,
  },
  input: {
    minHeight: 120,
    borderWidth: 1,
    borderRadius: radii.control,
    backgroundColor: colors.paper,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.ink,
  },
})
