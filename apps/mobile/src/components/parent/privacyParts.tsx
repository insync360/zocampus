// My data and privacy's pieces (no export: drawn as profile_settings): a consent row, a request card with the export
// to download, and the grievance officer. Behaviour as before the redesign; only the look changed.
import * as WebBrowser from 'expo-web-browser'
import { useState } from 'react'
import { Linking, StyleSheet, View } from 'react-native'
import { ApiError } from '@shared/api/client'
import { formatDate } from '@shared/format'
import {
  requestClosed,
  type ChildConsentView,
  type ConsentPurpose,
  type ConsentState,
  type PrivacyRequest,
} from '@shared/privacy'
import { currentNotice, noticeLanguage } from '@shared/privacy-notice'
import { privacyApi } from '../../data/client'
import { useGrievanceContact } from '../../data/privacy'
import { useT } from '../../i18n'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { useToast } from '../../ui'
import { GlassCard, PButton, PText, StatusPill } from '../../ui/parent'
import { consentEffectLines } from '../consentUi'

export function privacyDay(iso: string, lang: 'en' | 'hi' | 'kn' | 'te'): string {
  return formatDate(new Date(iso), { year: true, lang })
}

function megabytes(bytes: number): string {
  return (Math.max(bytes, 1024) / (1024 * 1024)).toFixed(bytes < 104_858 ? 2 : 1)
}

/** The server's refusal, the offline sentence, or a fallback. */
export function useFailureText() {
  const native = useT('shell')
  return (e: unknown, fallback: string): string => {
    if (e instanceof ApiError) {
      if (e.code === 'network_error' || e.code === 'timeout') return native('native.more.offline')
      return e.message || fallback
    }
    return fallback
  }
}

/** One purpose: its notice text, the current answer (pill), what it changes, and Agree / Withdraw. */
export function ConsentRow({
  purpose,
  state,
  effect,
  onChange,
  busy,
}: {
  purpose: ConsentPurpose
  state: ConsentState | undefined
  effect?: ChildConsentView
  onChange: (granted: boolean) => void
  busy: boolean
}) {
  const t = useT('privacy')
  const language = usePrefs((s) => s.language)
  const text = currentNotice().text[noticeLanguage(language)].purposes[purpose]
  const agreed = state?.decision === 'granted'
  const answered = state?.decision != null
  const status = agreed ? t('consent.agreed') : answered ? t('consent.notAgreed') : t('consent.notAnswered')
  const since = [
    state?.decidedAt ? t('consent.since', { date: privacyDay(state.decidedAt, language) }) : '',
    state?.method === 'paper' ? t('consent.onPaper') : '',
  ].filter(Boolean)
  return (
    <View style={styles.row}>
      <PText variant="title">{text.label}</PText>
      <PText variant="body" tone="variant">
        {text.body}
      </PText>
      <View style={styles.line}>
        <StatusPill tone={agreed ? 'good' : answered ? 'neutral' : 'warn'} dot label={status} />
        {since.length ? (
          <PText variant="bodySm" tone="variant" style={styles.grow}>
            {since.join(' · ')}
          </PText>
        ) : null}
      </View>
      {effect ? (
        <PText variant="bodySm" tone="variant">
          {consentEffectLines(t, effect, state).join(' ')}
        </PText>
      ) : null}
      <PButton
        tone="secondary"
        disabled={busy}
        label={agreed ? t('consent.withdraw') : t('consent.agree')}
        accessibilityHint={text.label}
        onPress={() => onChange(!agreed)}
      />
    </View>
  )
}

/** A request to the school: its number, kind and status, the answer, the export to download, and Withdraw. */
export function RequestCard({
  request,
  onChanged,
}: {
  request: PrivacyRequest
  onChanged: (r: PrivacyRequest) => void
}) {
  const t = useT('privacy')
  const language = usePrefs((s) => s.language)
  const toast = useToast()
  const failure = useFailureText()
  const [busy, setBusy] = useState(false)
  const file = request.export
  const outcome = request.erasure?.outcome
  const openFile = async (index: number) => {
    try {
      const link = await privacyApi.myExportLink(request.id, index)
      // Only a secure link is handed to the browser: anything else is treated as a failed export.
      if (!link.url.toLowerCase().startsWith('https://')) throw new Error('unsafe export link')
      await WebBrowser.openBrowserAsync(link.url)
    } catch (e) {
      toast.show(failure(e, t('export.linkFailed')), 'error')
    }
  }
  const withdraw = async () => {
    setBusy(true)
    try {
      onChanged(await privacyApi.withdraw(request.id))
      toast.show(t('requests.withdrawn'))
    } catch (e) {
      toast.show(failure(e, t('requests.failed')), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <GlassCard style={styles.card}>
      <PText variant="title">{`${request.ref} · ${t(`kind.${request.kind}`)}`}</PText>
      <StatusPill tone={request.status === 'completed' ? 'good' : 'warn'} dot label={t(`status.${request.status}`)} />
      <PText variant="bodySm" tone="variant">
        {`${request.student ? t('requests.about', { name: request.student.name }) : t('requests.family')} · ${privacyDay(request.raisedAt, language)}`}
      </PText>
      {request.details ? (
        <PText variant="body" tone="variant">
          {request.details}
        </PText>
      ) : null}
      {!requestClosed(request.status) ? (
        <PText variant="bodySm" tone="variant">
          {request.overdue
            ? t('requests.overdue')
            : t('requests.due', { date: privacyDay(`${request.dueOn}T00:00:00`, language) })}
        </PText>
      ) : null}
      {request.response ? (
        <View style={styles.tile}>
          <PText variant="labelSm" tone="variant">
            {t('requests.answer')}
          </PText>
          <PText variant="body">{request.response}</PText>
        </View>
      ) : null}
      {file && (file.status === 'queued' || file.status === 'running') ? (
        <PText variant="body" tone="variant" accessibilityRole="text">
          {t('export.preparing')}
        </PText>
      ) : null}
      {file?.status === 'failed' ? (
        <PText variant="body" tone="variant">
          {t('export.failed')}
        </PText>
      ) : null}
      {file?.status === 'expired' ? (
        <PText variant="body" tone="variant">
          {t('export.expired')}
        </PText>
      ) : null}
      {file?.status === 'ready' ? (
        <View style={styles.group}>
          <PText variant="labelLg">{t('export.ready')}</PText>
          {file.parts.map((part, index) => (
            <PButton
              key={part.name}
              tone="secondary"
              label={`${t('export.download', { name: part.name })} · ${t('export.size', { size: megabytes(part.sizeBytes) })}`}
              onPress={() => void openFile(index)}
            />
          ))}
          {file.expiresAt ? (
            <PText variant="bodySm" tone="variant">
              {t('export.expires', { date: privacyDay(file.expiresAt, language) })}
            </PText>
          ) : null}
        </View>
      ) : null}
      {outcome ? (
        <View style={styles.tile}>
          <PText variant="labelLg">{t('erasure.done')}</PText>
          <PText variant="bodySm" tone="variant">
            {t('erasure.kept')}
          </PText>
          {outcome.kept.map((k) => (
            <PText key={k.key} variant="body" tone="variant">
              {`${k.label} (${t('erasure.records', { count: k.count })}): ${k.why}`}
            </PText>
          ))}
        </View>
      ) : null}
      {!requestClosed(request.status) && request.kind !== 'access' && !request.erasure?.startedAt ? (
        <PButton tone="secondary" label={t('requests.withdraw')} loading={busy} onPress={() => void withdraw()} />
      ) : null}
    </GlassCard>
  )
}

/** The school's grievance officer, with their email and phone as links. Nothing while it loads. */
export function GrievanceCard() {
  const t = useT('privacy')
  const { data: officer, status } = useGrievanceContact()
  if (status === 'pending') return null
  return (
    <GlassCard style={styles.card}>
      <PText variant="titleLg" accessibilityRole="header">
        {t('help.officer')}
      </PText>
      <PText variant="body" tone="variant">
        {t('help.officerHelp')}
      </PText>
      {officer ? (
        <>
          <PText variant="title">{officer.name}</PText>
          {officer.email ? (
            <PText
              variant="body"
              tone="primary"
              accessibilityRole="link"
              accessibilityLabel={`${t('help.email')} ${officer.email}`}
              onPress={() => void Linking.openURL(`mailto:${officer.email}`)}
              style={styles.link}
            >
              {officer.email}
            </PText>
          ) : null}
          {officer.phone ? (
            <PText
              variant="body"
              tone="primary"
              accessibilityRole="link"
              accessibilityLabel={`${t('help.phone')} ${officer.phone}`}
              onPress={() => void Linking.openURL(`tel:${officer.phone}`)}
              style={styles.link}
              tabular
            >
              {officer.phone}
            </PText>
          ) : null}
        </>
      ) : (
        <PText variant="body" tone="variant">
          {t('help.none')}
        </PText>
      )}
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  row: {
    gap: pSpace.sm,
    paddingVertical: pSpace.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: pColors.outlineVariant,
  },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: pSpace.sm },
  grow: { flexShrink: 1 },
  card: { gap: pSpace.sm },
  group: { gap: pSpace.sm },
  tile: { gap: pSpace.xs, padding: pSpace.md, borderRadius: pRadii.md, backgroundColor: pColors.surfaceContainerLow },
  link: { textDecorationLine: 'underline', paddingVertical: pSpace.sm },
})
