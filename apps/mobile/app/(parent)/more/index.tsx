import * as WebBrowser from 'expo-web-browser'
import { router } from 'expo-router'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { Loadable } from '../../../src/components/Loadable'
import { VersionRow } from '../../../src/components/VersionRow'
import { useChildren, useSelectedChild } from '../../../src/data/children'
import { useMe } from '../../../src/data/me'
import { useT } from '../../../src/i18n'
import { LockSetting } from '../../../src/lock/LockSetting'
import { pSpace } from '../../../src/parentTheme'
import { schoolWebAddress, signOut } from '../../../src/session'
import { usePrefs } from '../../../src/store/prefs'
import { useToast } from '../../../src/ui'
import {
  Avatar,
  GlassCard,
  LanguagePills,
  PBackHeader,
  PButton,
  PListRow,
  PScreen,
  PText,
  StatusPill,
} from '../../../src/ui/parent'

/**
 * Profile & settings (profile_settings), opened from the header's avatar. It replaced the More tab and keeps the same
 * route (/more) and everything More had: the parent's details, the children (now one tap to switch), language, unlock
 * with fingerprint or face, My data and privacy, Help, sign-out and the app version.
 */
export default function ParentProfile() {
  const shell = useT('shell')
  const t = useT('auth')
  const privacy = useT('privacy')
  const toast = useToast()
  const school = usePrefs((s) => s.school)
  const me = useMe()
  const { children, status: childrenStatus, retry } = useChildren()
  const { child: selected, select } = useSelectedChild()
  const [leaving, setLeaving] = useState(false)

  async function leave() {
    setLeaving(true)
    try {
      await signOut()
      toast.show(t('app.signedOut'))
    } finally {
      setLeaving(false)
    }
  }

  // The school's own help page, in the in-app browser.
  const openHelp = () => {
    if (school) void WebBrowser.openBrowserAsync(`${schoolWebAddress(school.subdomain)}/help`)
  }
  const back = () => (router.canGoBack() ? router.back() : router.replace('/(parent)'))

  return (
    <PScreen header={<PBackHeader title={shell('native.parent.profileTitle')} onBack={back} />}>
      <GlassCard style={styles.identity}>
        <Avatar name={me.data?.user.name ?? ''} size={64} />
        <View style={styles.grow}>
          {school ? (
            <PText variant="labelSm" tone="primary">
              {school.name}
            </PText>
          ) : null}
          <Loadable status={me.status} error={me.error} retry={() => void me.refetch()}>
            {me.data ? (
              <>
                <PText variant="headline" accessibilityRole="header">
                  {me.data.user.name}
                </PText>
                <PText variant="bodySm" tone="variant" tabular>
                  {`${shell('native.more.phone')}: ${me.data.user.phone ?? shell('native.more.noPhone')}`}
                </PText>
              </>
            ) : null}
          </Loadable>
        </View>
      </GlassCard>

      <GlassCard style={styles.section}>
        <PText variant="titleLg" accessibilityRole="header">
          {shell('native.more.children')}
        </PText>
        <Loadable status={childrenStatus} retry={retry}>
          {children.length === 0 ? (
            <PText variant="body" tone="variant">
              {shell('native.more.noChildren')}
            </PText>
          ) : (
            <View style={styles.list}>
              {children.map((c) => {
                const active = c.id === selected?.id
                const subtitle = c.sectionLabel ?? c.admissionNo
                const pill = active ? shell('selected') : shell('native.parent.switchChild')
                return (
                  <PListRow
                    key={c.id}
                    look="tile"
                    title={c.name}
                    subtitle={subtitle}
                    leading={<Avatar name={c.name} size={40} />}
                    trailing={<StatusPill tone={active ? 'good' : 'info'} label={pill} />}
                    accessibilityLabel={`${c.name}, ${subtitle}, ${pill}`}
                    onPress={active || children.length < 2 ? undefined : () => select(c.id)}
                  />
                )
              })}
            </View>
          )}
        </Loadable>
      </GlassCard>

      <GlassCard style={styles.section}>
        <PText variant="titleLg" accessibilityRole="header">
          {t('app.language')}
        </PText>
        <LanguagePills />
      </GlassCard>

      <GlassCard style={styles.links}>
        <LockSetting />
        <PListRow
          title={privacy('menu.myData')}
          subtitle={shell('native.more.privacyHint')}
          onPress={() => router.push('/(parent)/more/privacy')}
        />
        <PListRow title={privacy('help.title')} subtitle={shell('native.more.helpHint')} onPress={openHelp} />
      </GlassCard>

      <View style={styles.footer}>
        <PButton tone="danger" label={t('app.signOut')} loading={leaving} onPress={() => void leave()} />
        <VersionRow />
      </View>
    </PScreen>
  )
}

const styles = StyleSheet.create({
  identity: { flexDirection: 'row', alignItems: 'center', gap: pSpace.lg },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  section: { gap: pSpace.md },
  list: { gap: pSpace.md },
  links: { gap: pSpace.xs, paddingVertical: pSpace.md },
  footer: { alignItems: 'center', gap: pSpace.md, paddingTop: pSpace.sm },
})
