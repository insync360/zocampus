// My data and privacy's two sheets in the parent look: raising a request, and the privacy notice.
import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { newIdempotencyKey } from '@shared/api/client'
import { REQUEST_KINDS, REQUEST_TEXT_MAX, type MyPrivacy, type PrivacyRequest, type RequestKind } from '@shared/privacy'
import { currentNotice, noticeLanguage } from '@shared/privacy-notice'
import { privacyApi } from '../../data/client'
import { useT } from '../../i18n'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { useToast } from '../../ui'
import { Chip, iconFor, PButton, PSheet, PText } from '../../ui/parent'
import { PNoteField } from './attendanceNoteField'
import { useFailureText } from './privacyParts'

/** "New request": the kind (each with its help line), the child it is about, the details, Send. */
export function NewRequestSheet({
  visible,
  onClose,
  me,
  onRaised,
}: {
  visible: boolean
  onClose: () => void
  me: MyPrivacy
  onRaised: (r: PrivacyRequest) => void
}) {
  const t = useT('privacy')
  const toast = useToast()
  const failure = useFailureText()
  const [kind, setKind] = useState<RequestKind>('access')
  const [studentId, setStudentId] = useState('')
  const [details, setDetails] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  // One key per request being written: a retry after a timeout reuses it, so the school gets one request.
  const [key, setKey] = useState(() => newIdempotencyKey())
  const needChild = kind === 'erasure' && !studentId
  const needDetails = (kind === 'correction' || kind === 'grievance') && !details.trim()
  const Check = iconFor('check')

  const submit = async () => {
    setTried(true)
    if (needChild || needDetails || busy) return
    setBusy(true)
    try {
      const raised = await privacyApi.raise(
        { kind, ...(studentId ? { studentId } : {}), ...(details.trim() ? { details: details.trim() } : {}) },
        key,
      )
      onRaised(raised)
      toast.show(t('requests.raised'))
      setKey(newIdempotencyKey())
      setDetails('')
      setTried(false)
      onClose()
    } catch (e) {
      toast.show(failure(e, t('requests.failed')), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <PSheet visible={visible} onClose={onClose} title={t('form.title')}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
        <View style={styles.group}>
          <PText variant="label">{t('form.kind')}</PText>
          <View accessibilityRole="radiogroup" style={styles.group}>
            {REQUEST_KINDS.map((k) => {
              const on = kind === k
              return (
                <Pressable
                  key={k}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on, selected: on }}
                  accessibilityLabel={t(`kind.${k}`)}
                  onPress={() => setKind(k)}
                  style={({ pressed }) => [styles.kind, on && styles.kindOn, pressed && styles.pressed]}
                >
                  <View style={styles.kindText}>
                    <PText variant="title">{t(`kind.${k}`)}</PText>
                    <PText variant="bodySm" tone="variant">
                      {t(`kindHelp.${k}`)}
                    </PText>
                  </View>
                  {on ? <Check color={pColors.primary} size={pSizes.icon} strokeWidth={2.4} /> : null}
                </Pressable>
              )
            })}
          </View>
        </View>
        {me.children.length > 0 ? (
          <View style={styles.group}>
            <PText variant="label">{t('form.child')}</PText>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              {kind !== 'erasure' ? (
                <Chip
                  role="radio"
                  label={t('form.allChildren')}
                  selected={studentId === ''}
                  onPress={() => setStudentId('')}
                />
              ) : null}
              {me.children.map((c) => (
                <Chip
                  key={c.studentId}
                  role="radio"
                  label={c.name}
                  selected={studentId === c.studentId}
                  onPress={() => setStudentId(c.studentId)}
                />
              ))}
            </View>
            {tried && needChild ? (
              <PText variant="bodySm" tone="error" accessibilityRole="alert">
                {t('form.needChild')}
              </PText>
            ) : null}
          </View>
        ) : null}
        <PNoteField
          label={t('form.details')}
          value={details}
          onChangeText={setDetails}
          maxLength={REQUEST_TEXT_MAX}
          hint={t('form.detailsHint')}
          error={tried && needDetails ? t('form.needDetails') : null}
        />
        <PButton label={t('form.send')} loading={busy} onPress={() => void submit()} />
        <PButton tone="secondary" label={t('form.cancel')} onPress={onClose} />
      </ScrollView>
    </PSheet>
  )
}

/** The privacy notice in the app's language: its version (and draft label), what it says, and each purpose. */
export function NoticeSheet({ visible, onClose, me }: { visible: boolean; onClose: () => void; me: MyPrivacy }) {
  const t = useT('privacy')
  const language = usePrefs((s) => s.language)
  const text = currentNotice().text[noticeLanguage(language)]
  return (
    <PSheet visible={visible} onClose={onClose} title={text.title}>
      <ScrollView contentContainerStyle={styles.notice}>
        <PText variant="bodySm" tone="variant">
          {t('notice.version', { version: me.notice.version })}
        </PText>
        {me.notice.status === 'draft' ? (
          <PText variant="label" tone="error">
            {text.draftLabel}
          </PText>
        ) : null}
        <PText variant="body" tone="variant">
          {text.intro}
        </PText>
        <PText variant="body" tone="variant">
          {text.always}
        </PText>
        <PText variant="title">{text.optionalHeading}</PText>
        {me.purposes.map((purpose) => (
          <PText key={purpose} variant="body" tone="variant">
            {`${text.purposes[purpose].label}: ${text.purposes[purpose].body}`}
          </PText>
        ))}
        <PText variant="body" tone="variant">
          {text.rights}
        </PText>
        <PText variant="body" tone="variant">
          {text.withdraw}
        </PText>
        <PButton label={t('help.close')} onPress={onClose} />
      </ScrollView>
    </PSheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: pSpace.lg, paddingBottom: pSpace.sm },
  notice: { gap: pSpace.sm, paddingBottom: pSpace.sm },
  group: { gap: pSpace.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  kind: {
    minHeight: pSizes.control,
    flexDirection: 'row',
    alignItems: 'center',
    gap: pSpace.md,
    padding: pSpace.md,
    borderRadius: pRadii.xl,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: pColors.surfaceContainerLow,
  },
  kindOn: { borderColor: pColors.primary, backgroundColor: pColors.surfaceContainerLowest },
  kindText: { flex: 1, gap: 2 },
  pressed: { opacity: 0.85 },
})
