// DPDP consent gate: the same rule as the web's parent ConsentGate (src/components/parent/ConsentGate.tsx). Until every
// optional use has an answer under the current privacy notice, a parent sees the notice and the choices before any
// tab. Each use is a separate yes or no, none is pre-selected, and "no" to all is a complete answer.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import { currentNotice, noticeLanguage } from '@shared/privacy-notice'
import { useT } from '../i18n'
import { privacyApi } from '../data/client'
import { pendingQuestions, useMyPrivacy, useSetMyPrivacy } from '../data/privacy'
import { usePrefs } from '../store/prefs'
import { colors, radii } from '../theme'
import { Button, Card, Screen, Text, useToast } from '../ui'
import { Loadable } from './Loadable'
import { Question, type Choice } from './consentUi'

export function ConsentGate({ children }: { children: ReactNode }) {
  const t = useT('privacy')
  const native = useT('shell')
  const toast = useToast()
  const language = usePrefs((s) => s.language)
  const { data: me, status } = useMyPrivacy()
  const setMe = useSetMyPrivacy()
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  // A failed save must not lock the parent out: "no answer" already means no, so the questions can wait until the next
  // visit (the web does the same).
  const [failed, setFailed] = useState(false)
  const [later, setLater] = useState(false)
  const [key, setKey] = useState(() => newIdempotencyKey())
  const questions = useMemo(() => (me ? pendingQuestions(me) : []), [me])
  const text = currentNotice().text[noticeLanguage(language)]

  // A fresh set of questions (another child added, a new notice) starts unanswered.
  useEffect(() => {
    setChoices({})
    setTried(false)
  }, [me?.notice.version, questions.length])

  // Nothing opens until the server has answered. If it can't (an error with nothing saved), the app is not held back,
  // as on the web: the gate closes only when the server says something is unanswered.
  if (status === 'pending') {
    return (
      <Screen>
        <Loadable status="pending" retry={() => undefined}>
          {null}
        </Loadable>
      </Screen>
    )
  }
  if (status !== 'success' || !me || !me.pending || questions.length === 0 || later) return <>{children}</>

  const save = async () => {
    setTried(true)
    if (questions.some((q) => !choices[q.key])) return
    setBusy(true)
    try {
      const next = await privacyApi.answer(
        {
          noticeVersion: me.notice.version,
          language: noticeLanguage(language),
          answers: questions.map((q) => ({
            purpose: q.purpose,
            ...(q.studentId ? { studentId: q.studentId } : {}),
            granted: choices[q.key] === 'yes',
          })),
        },
        key,
      )
      setMe(next)
      setKey(newIdempotencyKey())
      toast.show(t('gate.saved'))
    } catch (e) {
      setFailed(true)
      const offline = e instanceof ApiError && (e.code === 'network_error' || e.code === 'timeout')
      toast.show(
        offline
          ? native('native.more.offline')
          : e instanceof ApiError && e.status === 409
            ? t('gate.changed')
            : t('gate.failed'),
        'error',
      )
    } finally {
      setBusy(false)
    }
  }

  const childIds = [...new Set(questions.filter((q) => q.studentId).map((q) => q.studentId!))]
  const mine = questions.filter((q) => !q.studentId)
  const renderQuestion = (q: (typeof questions)[number]) => (
    <Question
      key={q.key}
      label={text.purposes[q.purpose].label}
      body={text.purposes[q.purpose].body}
      value={choices[q.key]}
      onChange={(v) => setChoices((c) => ({ ...c, [q.key]: v }))}
      missing={tried && !choices[q.key]}
    />
  )

  return (
    <Screen>
      <Text variant="title" accessibilityRole="header">
        {t('gate.title')}
      </Text>
      <Text variant="heading">{text.title}</Text>
      {me.notice.status === 'draft' ? (
        <View style={styles.draft}>
          <Text variant="caption" weight="bold">
            {text.draftLabel}
          </Text>
        </View>
      ) : null}
      <Card style={{ gap: 12 }}>
        <Text variant="body" tone="ink2">
          {text.intro}
        </Text>
        <Text variant="body" tone="ink2">
          {text.always}
        </Text>
      </Card>
      <Text variant="heading">{text.optionalHeading}</Text>
      {childIds.map((studentId) => {
        const forChild = questions.filter((q) => q.studentId === studentId)
        return (
          <View key={studentId} style={{ gap: 8 }}>
            <Text variant="label" tone="ink3">
              {t('gate.child', { name: forChild[0]!.child! })}
            </Text>
            {forChild.map(renderQuestion)}
          </View>
        )
      })}
      {mine.length > 0 ? (
        <View style={{ gap: 8 }}>
          <Text variant="label" tone="ink3">
            {t('gate.you')}
          </Text>
          {mine.map(renderQuestion)}
        </View>
      ) : null}
      <Text variant="body" tone="ink2">
        {text.rights}
      </Text>
      <Text variant="body" tone="ink2">
        {text.withdraw}
      </Text>
      <Button label={t('gate.save')} loading={busy} onPress={() => void save()} />
      {failed ? <Button tone="secondary" label={t('gate.later')} onPress={() => setLater(true)} /> : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  draft: {
    borderWidth: 1,
    borderColor: colors.warn,
    backgroundColor: colors.paper,
    borderRadius: radii.control,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
})
