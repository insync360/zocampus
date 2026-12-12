// "Raise a query" for the selected child, in the parent sheet: a category and a sentence or two. One tap sends one
// query (the same rules as before the redesign; only the look changed).
import { useEffect, useRef, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { MAX_MESSAGE_LENGTH, QUERY_CATEGORIES, type ApiParentQuery, type QueryCategory } from '@shared/threads'
import type { Child } from '../../data/children'
import { newDraft } from '../../data/inbox'
import { useRaiseQuery } from '../../data/inboxThreads'
import { useT } from '../../i18n'
import { pSpace } from '../../parentTheme'
import { useToast } from '../../ui'
import { Chip, PButton, PSheet, PText } from '../../ui/parent'
import { useWriteError } from '../inbox/bits'
import { InboxTextArea } from './inboxBits'
import { CATEGORY_KEY } from './inboxQueryMeta'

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
    <PSheet visible={visible} onClose={onClose} title={t('queries.raise')}>
      {/* Scrolls inside the sheet, so a large font or the keyboard never hides the buttons. */}
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        <PText variant="body" tone="variant">
          {t('queries.panelDescription')}
        </PText>
        <PText variant="labelLg">{t('queries.col.category')}</PText>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('queries.col.category')} style={styles.chips}>
          {QUERY_CATEGORIES.map((cat) => (
            <Chip
              key={cat}
              role="radio"
              label={t(CATEGORY_KEY[cat])}
              selected={category === cat}
              onPress={() => {
                if (cat !== category) draft.current = newDraft()
                setCategory(cat)
              }}
            />
          ))}
        </View>
        {submitted && errors.category ? (
          <PText variant="bodySm" tone="error" accessibilityRole="alert">
            {errors.category}
          </PText>
        ) : null}
        <PText variant="labelLg">{t('queries.field.message')}</PText>
        <InboxTextArea
          accessibilityLabel={t('queries.field.message')}
          value={text}
          onChangeText={(value) => {
            setText(value)
            draft.current = newDraft()
          }}
          placeholder={t('queries.field.messagePlaceholder')}
          invalid={submitted && Boolean(errors.text)}
          minHeight={120}
        />
        {submitted && errors.text ? (
          <PText variant="bodySm" tone="error" accessibilityRole="alert">
            {errors.text}
          </PText>
        ) : null}
        <PButton label={t('queries.submit')} onPress={() => void submit()} loading={saving} disabled={saving} />
        <PButton tone="secondary" label={c('cancel')} onPress={onClose} />
      </ScrollView>
    </PSheet>
  )
}

const styles = StyleSheet.create({
  form: { gap: pSpace.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
})
