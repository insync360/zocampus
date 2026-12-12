// My data and privacy (DPDP): the parent's consent choices, their requests to the school with the export to download,
// the privacy notice, and the grievance officer. Mirrors the web's ParentPrivacy. Every change needs the network.
// No export of its own: it follows profile_settings (a back header, glass cards, pill buttons, bottom sheets).
import { router } from 'expo-router'
import { useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import { isChildPurpose, type ConsentPurpose } from '@shared/privacy'
import { noticeLanguage } from '@shared/privacy-notice'
import { Loadable } from '../../../../src/components/Loadable'
import { ConsentRow, GrievanceCard, RequestCard, useFailureText } from '../../../../src/components/parent/privacyParts'
import { NewRequestSheet, NoticeSheet } from '../../../../src/components/parent/privacySheets'
import { privacyApi } from '../../../../src/data/client'
import { useMergeRequest, useMyPrivacy, useMyRequests, useSetMyPrivacy } from '../../../../src/data/privacy'
import { useT } from '../../../../src/i18n'
import { pSpace } from '../../../../src/parentTheme'
import { usePrefs } from '../../../../src/store/prefs'
import { useToast } from '../../../../src/ui'
import { GlassCard, iconFor, PBackHeader, PButton, PScreen, PText } from '../../../../src/ui/parent'

export default function ParentPrivacy() {
  const t = useT('privacy')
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
    <PScreen header={<PBackHeader title={t('title')} onBack={back} />}>
      <PText variant="body" tone="variant">
        {t('subtitle')}
      </PText>
      <Loadable status={status} error={error} retry={() => void refetch()}>
        {me ? (
          <>
            <PButton
              tone="secondary"
              icon={iconFor('description')}
              label={t('notice.read')}
              onPress={() => setNotice(true)}
            />
            <GlassCard style={styles.card}>
              <PText variant="titleLg" accessibilityRole="header">
                {t('consent.title')}
              </PText>
              <PText variant="body" tone="variant">
                {t('consent.help')}
              </PText>
              {me.purposes.length === 0 ? <PText variant="body">{t('consent.none')}</PText> : null}
              {childPurposes.length > 0
                ? me.children.map((child) => (
                    <View key={child.studentId} style={styles.group}>
                      <PText variant="label" tone="primary">
                        {t('gate.child', { name: child.name })}
                      </PText>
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
                <View style={styles.group}>
                  <PText variant="label" tone="primary">
                    {t('consent.you')}
                  </PText>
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
            </GlassCard>

            <View style={styles.section}>
              <PText variant="titleLg" accessibilityRole="header">
                {t('requests.title')}
              </PText>
              <PText variant="body" tone="variant">
                {t('requests.help')}
              </PText>
              <PText variant="bodySm" tone="variant">
                {t('requests.target', { days: me.responseTargetDays })}
              </PText>
            </View>
            <PButton label={t('requests.new')} icon={iconFor('add')} onPress={() => setRaising(true)} />
            <Loadable status={requests.status} error={requests.error} retry={() => void requests.refetch()}>
              {(requests.data ?? []).length === 0 ? (
                <GlassCard style={styles.empty}>
                  <PText variant="title">{t('requests.empty')}</PText>
                  <PText variant="body" tone="variant">
                    {t('requests.emptyHelp')}
                  </PText>
                </GlassCard>
              ) : (
                (requests.data ?? []).map((r) => <RequestCard key={r.id} request={r} onChanged={merge} />)
              )}
            </Loadable>
            <GrievanceCard />
            <NewRequestSheet visible={raising} onClose={() => setRaising(false)} me={me} onRaised={merge} />
            <NoticeSheet visible={notice} onClose={() => setNotice(false)} me={me} />
          </>
        ) : null}
      </Loadable>
    </PScreen>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.sm },
  group: { marginTop: pSpace.md },
  section: { gap: pSpace.xs },
  empty: { gap: pSpace.xs },
})
