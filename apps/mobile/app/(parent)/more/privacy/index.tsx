// My data and privacy (DPDP): the parent's consent choices, their requests to the school with the export to download,
// the privacy notice, and the grievance officer. Mirrors the web's ParentPrivacy. Every change needs the network.
import * as WebBrowser from 'expo-web-browser'
import { router } from 'expo-router'
import { useRef, useState } from 'react'
import { Linking, Pressable, StyleSheet, TextInput, View } from 'react-native'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import { formatDate } from '@shared/format'
import {
  REQUEST_KINDS,
  REQUEST_TEXT_MAX,
  isChildPurpose,
  requestClosed,
  type ConsentPurpose,
  type ConsentState,
  type ChildConsentView,
  type MyPrivacy,
  type PrivacyRequest,
  type RequestKind,
} from '@shared/privacy'
import { currentNotice, noticeLanguage } from '@shared/privacy-notice'
import { Loadable } from '../../../../src/components/Loadable'
import { consentEffectLines } from '../../../../src/components/consentUi'
import { privacyApi } from '../../../../src/data/client'
import {
  useGrievanceContact,
  useMergeRequest,
  useMyPrivacy,
  useMyRequests,
  useSetMyPrivacy,
} from '../../../../src/data/privacy'
import { useScript, useT } from '../../../../src/i18n'
import { usePrefs } from '../../../../src/store/prefs'
import { colors, fontFamily, radii, sizes } from '../../../../src/theme'
import { Button, Card, Sheet, Text, useToast } from '../../../../src/ui'
import { PScreen } from '../../../../src/ui/parent'

function day(iso: string, lang: 'en' | 'hi' | 'kn' | 'te'): string {
  return formatDate(new Date(iso), { year: true, lang })
}

function megabytes(bytes: number): string {
  return (Math.max(bytes, 1024) / (1024 * 1024)).toFixed(bytes < 104_858 ? 2 : 1)
}

/** The server's refusal, the offline sentence, or a fallback. */
function useFailureText() {
  const native = useT('shell')
  return (e: unknown, fallback: string): string => {
    if (e instanceof ApiError) {
      if (e.code === 'network_error' || e.code === 'timeout') return native('native.more.offline')
      return e.message || fallback
    }
    return fallback
  }
}

function ConsentRow({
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
  return (
    <View style={styles.row}>
      <Text variant="label">{text.label}</Text>
      <Text variant="body" tone="ink2">
        {text.body}
      </Text>
      <Text variant="caption" tone={agreed ? 'good' : answered ? 'ink3' : 'warn'}>
        {[
          status,
          state?.decidedAt ? t('consent.since', { date: day(state.decidedAt, language) }) : '',
          state?.method === 'paper' ? t('consent.onPaper') : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
      {effect ? (
        <Text variant="caption" tone="ink2">
          {consentEffectLines(t, effect, state).join(' ')}
        </Text>
      ) : null}
      <Button
        tone="secondary"
        disabled={busy}
        label={agreed ? t('consent.withdraw') : t('consent.agree')}
        accessibilityHint={text.label}
        onPress={() => onChange(!agreed)}
      />
    </View>
  )
}

function RequestCard({ request, onChanged }: { request: PrivacyRequest; onChanged: (r: PrivacyRequest) => void }) {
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
    <Card style={{ gap: 8 }}>
      <Text variant="label">{`${request.ref} · ${t(`kind.${request.kind}`)}`}</Text>
      <Text variant="caption" tone={request.status === 'completed' ? 'good' : 'warn'}>
        {t(`status.${request.status}`)}
      </Text>
      <Text variant="caption" tone="ink3">
        {`${request.student ? t('requests.about', { name: request.student.name }) : t('requests.family')} · ${day(request.raisedAt, language)}`}
      </Text>
      {request.details ? (
        <Text variant="body" tone="ink2">
          {request.details}
        </Text>
      ) : null}
      {!requestClosed(request.status) ? (
        <Text variant="caption" tone="ink3">
          {request.overdue
            ? t('requests.overdue')
            : t('requests.due', { date: day(`${request.dueOn}T00:00:00`, language) })}
        </Text>
      ) : null}
      {request.response ? (
        <View style={styles.answer}>
          <Text variant="caption" tone="ink3">
            {t('requests.answer')}
          </Text>
          <Text variant="body">{request.response}</Text>
        </View>
      ) : null}
      {file && (file.status === 'queued' || file.status === 'running') ? (
        <Text variant="body" tone="ink2" accessibilityRole="text">
          {t('export.preparing')}
        </Text>
      ) : null}
      {file?.status === 'failed' ? (
        <Text variant="body" tone="ink2">
          {t('export.failed')}
        </Text>
      ) : null}
      {file?.status === 'expired' ? (
        <Text variant="body" tone="ink2">
          {t('export.expired')}
        </Text>
      ) : null}
      {file?.status === 'ready' ? (
        <View style={{ gap: 8 }}>
          <Text variant="label">{t('export.ready')}</Text>
          {file.parts.map((part, index) => (
            <Button
              key={part.name}
              tone="secondary"
              label={`${t('export.download', { name: part.name })} · ${t('export.size', { size: megabytes(part.sizeBytes) })}`}
              onPress={() => void openFile(index)}
            />
          ))}
          {file.expiresAt ? (
            <Text variant="caption" tone="ink3">
              {t('export.expires', { date: day(file.expiresAt, language) })}
            </Text>
          ) : null}
        </View>
      ) : null}
      {outcome ? (
        <View style={{ gap: 4 }}>
          <Text variant="label">{t('erasure.done')}</Text>
          <Text variant="caption" tone="ink3">
            {t('erasure.kept')}
          </Text>
          {outcome.kept.map((k) => (
            <Text key={k.key} variant="body" tone="ink2">
              {`${k.label} (${t('erasure.records', { count: k.count })}): ${k.why}`}
            </Text>
          ))}
        </View>
      ) : null}
      {!requestClosed(request.status) && request.kind !== 'access' && !request.erasure?.startedAt ? (
        <Button tone="secondary" label={t('requests.withdraw')} loading={busy} onPress={() => void withdraw()} />
      ) : null}
    </Card>
  )
}

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, selected }}
      accessibilityLabel={label}
      onPress={onPress}
      style={[styles.chip, selected && { borderColor: colors.brand }]}
    >
      <Text variant="label" tone={selected ? 'accent' : 'ink2'}>
        {selected ? `✓ ${label}` : label}
      </Text>
    </Pressable>
  )
}

function NewRequestSheet({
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
  const script = useScript()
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
    <Sheet visible={visible} onClose={onClose} title={t('form.title')}>
      <View style={{ gap: 12 }}>
        <Text variant="label">{t('form.kind')}</Text>
        <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
          {REQUEST_KINDS.map((k) => (
            <Pressable
              key={k}
              accessibilityRole="radio"
              accessibilityState={{ checked: kind === k, selected: kind === k }}
              accessibilityLabel={t(`kind.${k}`)}
              onPress={() => setKind(k)}
              style={[styles.kind, kind === k && { borderColor: colors.brand }]}
            >
              <Text variant="label">{kind === k ? `✓ ${t(`kind.${k}`)}` : t(`kind.${k}`)}</Text>
              <Text variant="caption" tone="ink2">
                {t(`kindHelp.${k}`)}
              </Text>
            </Pressable>
          ))}
        </View>
        {me.children.length > 0 ? (
          <View style={{ gap: 8 }}>
            <Text variant="label">{t('form.child')}</Text>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              {kind !== 'erasure' ? (
                <Chip label={t('form.allChildren')} selected={studentId === ''} onPress={() => setStudentId('')} />
              ) : null}
              {me.children.map((c) => (
                <Chip
                  key={c.studentId}
                  label={c.name}
                  selected={studentId === c.studentId}
                  onPress={() => setStudentId(c.studentId)}
                />
              ))}
            </View>
            {tried && needChild ? (
              <Text variant="caption" tone="bad" accessibilityRole="alert">
                {t('form.needChild')}
              </Text>
            ) : null}
          </View>
        ) : null}
        <View style={{ gap: 6 }}>
          <Text variant="label">{t('form.details')}</Text>
          <TextInput
            accessibilityLabel={t('form.details')}
            multiline
            numberOfLines={5}
            maxLength={REQUEST_TEXT_MAX}
            value={details}
            onChangeText={setDetails}
            textAlignVertical="top"
            style={[styles.input, { fontFamily: fontFamily[script].regular }]}
          />
          {tried && needDetails ? (
            <Text variant="caption" tone="bad" accessibilityRole="alert">
              {t('form.needDetails')}
            </Text>
          ) : (
            <Text variant="caption" tone="ink3">
              {t('form.detailsHint')}
            </Text>
          )}
        </View>
        <Button label={t('form.send')} loading={busy} onPress={() => void submit()} />
        <Button tone="secondary" label={t('form.cancel')} onPress={onClose} />
      </View>
    </Sheet>
  )
}

function GrievanceCard() {
  const t = useT('privacy')
  const { data: officer, status } = useGrievanceContact()
  if (status === 'pending') return null
  return (
    <Card style={{ gap: 6 }}>
      <Text variant="heading" accessibilityRole="header">
        {t('help.officer')}
      </Text>
      <Text variant="body" tone="ink2">
        {t('help.officerHelp')}
      </Text>
      {officer ? (
        <>
          <Text variant="label">{officer.name}</Text>
          {officer.email ? (
            <Text
              variant="body"
              accessibilityRole="link"
              accessibilityLabel={`${t('help.email')} ${officer.email}`}
              onPress={() => void Linking.openURL(`mailto:${officer.email}`)}
              style={styles.link}
            >
              {officer.email}
            </Text>
          ) : null}
          {officer.phone ? (
            <Text
              variant="body"
              accessibilityRole="link"
              accessibilityLabel={`${t('help.phone')} ${officer.phone}`}
              onPress={() => void Linking.openURL(`tel:${officer.phone}`)}
              style={styles.link}
            >
              {officer.phone}
            </Text>
          ) : null}
        </>
      ) : (
        <Text variant="body" tone="ink2">
          {t('help.none')}
        </Text>
      )}
    </Card>
  )
}

export default function ParentPrivacy() {
  const t = useT('privacy')
  const native = useT('shell')
  const toast = useToast()
  const failure = useFailureText()
  const language = usePrefs((s) => s.language)
  const { data: me, status, error, refetch } = useMyPrivacy()
  const setMe = useSetMyPrivacy()
  const requests = useMyRequests()
  const merge = useMergeRequest()
  const [busy, setBusy] = useState(false)
  const [raising, setRaising] = useState(false)
  const [notice, setNotice] = useState(false)
  const text = currentNotice().text[noticeLanguage(language)]

  // One key per (purpose, child, answer) until it succeeds: a retry after a timeout reuses it, so the school records one answer.
  const keys = useRef(new Map<string, string>())
  const change = async (purpose: ConsentPurpose, granted: boolean, studentId?: string) => {
    if (!me) return
    const slot = `${purpose}:${studentId ?? ''}:${granted}`
    const key = keys.current.get(slot) ?? newIdempotencyKey()
    keys.current.set(slot, key)
    setBusy(true)
    try {
      const next = await privacyApi.answer(
        {
          noticeVersion: me.notice.version,
          language: noticeLanguage(language),
          answers: [{ purpose, granted, ...(studentId ? { studentId } : {}) }],
        },
        key,
      )
      keys.current.delete(slot)
      setMe(next)
      toast.show(t('consent.updated'))
    } catch (e) {
      toast.show(e instanceof ApiError && e.status === 409 ? t('gate.changed') : failure(e, t('gate.failed')), 'error')
    } finally {
      setBusy(false)
    }
  }

  const back = () => (router.canGoBack() ? router.back() : router.replace('/(parent)/more'))
  const childPurposes = me?.purposes.filter(isChildPurpose) ?? []
  const ownPurposes = me?.purposes.filter((p) => !isChildPurpose(p)) ?? []

  return (
    <PScreen gap={16}>
      <Button tone="secondary" label={native('native.more.back')} onPress={back} />
      <Text variant="title" accessibilityRole="header">
        {t('title')}
      </Text>
      <Text variant="body" tone="ink2">
        {t('subtitle')}
      </Text>
      <Loadable status={status} error={error} retry={() => void refetch()}>
        {me ? (
          <>
            <Button tone="secondary" label={t('notice.read')} onPress={() => setNotice(true)} />
            <Card style={{ gap: 4 }}>
              <Text variant="heading" accessibilityRole="header">
                {t('consent.title')}
              </Text>
              <Text variant="body" tone="ink2">
                {t('consent.help')}
              </Text>
              {me.purposes.length === 0 ? <Text variant="body">{t('consent.none')}</Text> : null}
              {childPurposes.length > 0
                ? me.children.map((child) => (
                    <View key={child.studentId} style={{ marginTop: 12 }}>
                      <Text variant="label" tone="ink3">
                        {t('gate.child', { name: child.name })}
                      </Text>
                      {childPurposes.map((purpose) => (
                        <ConsentRow
                          key={purpose}
                          purpose={purpose}
                          state={child.consents[purpose]}
                          effect={child.effect[purpose]}
                          busy={busy}
                          onChange={(granted) => void change(purpose, granted, child.studentId)}
                        />
                      ))}
                    </View>
                  ))
                : null}
              {ownPurposes.length > 0 ? (
                <View style={{ marginTop: 12 }}>
                  <Text variant="label" tone="ink3">
                    {t('consent.you')}
                  </Text>
                  {ownPurposes.map((purpose) => (
                    <ConsentRow
                      key={purpose}
                      purpose={purpose}
                      state={me.mine[purpose]}
                      busy={busy}
                      onChange={(granted) => void change(purpose, granted)}
                    />
                  ))}
                </View>
              ) : null}
            </Card>

            <Text variant="heading" accessibilityRole="header">
              {t('requests.title')}
            </Text>
            <Text variant="body" tone="ink2">
              {t('requests.help')}
            </Text>
            <Text variant="caption" tone="ink3">
              {t('requests.target', { days: me.responseTargetDays })}
            </Text>
            <Button label={t('requests.new')} onPress={() => setRaising(true)} />
            <Loadable status={requests.status} error={requests.error} retry={() => void requests.refetch()}>
              {(requests.data ?? []).length === 0 ? (
                <Card style={{ gap: 4 }}>
                  <Text variant="label">{t('requests.empty')}</Text>
                  <Text variant="body" tone="ink2">
                    {t('requests.emptyHelp')}
                  </Text>
                </Card>
              ) : (
                (requests.data ?? []).map((r) => <RequestCard key={r.id} request={r} onChanged={merge} />)
              )}
            </Loadable>
            <GrievanceCard />
            <NewRequestSheet visible={raising} onClose={() => setRaising(false)} me={me} onRaised={merge} />
            <Sheet visible={notice} onClose={() => setNotice(false)} title={text.title}>
              <View style={{ gap: 8 }}>
                <Text variant="caption" tone="ink3">
                  {t('notice.version', { version: me.notice.version })}
                </Text>
                {me.notice.status === 'draft' ? (
                  <Text variant="caption" weight="bold">
                    {text.draftLabel}
                  </Text>
                ) : null}
                <Text variant="body" tone="ink2">
                  {text.intro}
                </Text>
                <Text variant="body" tone="ink2">
                  {text.always}
                </Text>
                <Text variant="label">{text.optionalHeading}</Text>
                {me.purposes.map((purpose) => (
                  <Text key={purpose} variant="body" tone="ink2">
                    {`${text.purposes[purpose].label}: ${text.purposes[purpose].body}`}
                  </Text>
                ))}
                <Text variant="body" tone="ink2">
                  {text.rights}
                </Text>
                <Text variant="body" tone="ink2">
                  {text.withdraw}
                </Text>
                <Button label={t('help.close')} onPress={() => setNotice(false)} />
              </View>
            </Sheet>
          </>
        ) : null}
      </Loadable>
    </PScreen>
  )
}

const styles = StyleSheet.create({
  row: { gap: 6, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  answer: { backgroundColor: colors.paper2, borderRadius: radii.control, padding: 12, gap: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: sizes.control,
    paddingHorizontal: 12,
    justifyContent: 'center',
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
  },
  kind: {
    minHeight: sizes.control,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.card,
    padding: 12,
    gap: 2,
  },
  input: {
    minHeight: 120,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.control,
    padding: 12,
    fontSize: 16,
    color: colors.ink,
  },
  link: { textDecorationLine: 'underline' },
})
