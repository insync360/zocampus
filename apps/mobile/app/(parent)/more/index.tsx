import * as WebBrowser from 'expo-web-browser'
import Constants from 'expo-constants'
import { router } from 'expo-router'
import { ChevronRight } from 'lucide-react-native'
import { useState } from 'react'
import { View } from 'react-native'
import { LanguageSwitch } from '../../../src/components/LanguageSwitch'
import { Loadable } from '../../../src/components/Loadable'
import { config } from '../../../src/config'
import { useChildren } from '../../../src/data/children'
import { useMe } from '../../../src/data/me'
import { useT } from '../../../src/i18n'
import { LockSetting } from '../../../src/lock/LockSetting'
import { schoolWebAddress, signOut } from '../../../src/session'
import { usePrefs } from '../../../src/store/prefs'
import { colors } from '../../../src/theme'
import { Button, Card, ListRow, Screen, Text, useToast } from '../../../src/ui'

/** More: the parent's details, children, language, Privacy, Help, the app version and sign-out. */
export default function ParentMore() {
  const shell = useT('shell')
  const t = useT('auth')
  const privacy = useT('privacy')
  const toast = useToast()
  const school = usePrefs((s) => s.school)
  const me = useMe()
  const { children, status: childrenStatus, retry } = useChildren()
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
  const version = `${Constants.expoConfig?.version ?? config.versionCode}${config.variant === 'staging' ? ' (staging)' : ''}`

  return (
    <Screen>
      <Text variant="title" accessibilityRole="header">
        {shell('nav.more')}
      </Text>
      {school ? (
        <Text variant="label" tone="ink3">
          {school.name}
        </Text>
      ) : null}

      <Card style={{ gap: 4 }}>
        <Text variant="heading" accessibilityRole="header">
          {shell('native.more.profile')}
        </Text>
        <Loadable status={me.status} error={me.error} retry={() => void me.refetch()}>
          {me.data ? (
            <>
              <Text variant="body" weight="semibold">
                {me.data.user.name}
              </Text>
              <Text variant="body" tone="ink2">
                {`${shell('native.more.phone')}: ${me.data.user.phone ?? shell('native.more.noPhone')}`}
              </Text>
            </>
          ) : null}
        </Loadable>
      </Card>

      <Card style={{ gap: 4 }}>
        <Text variant="heading" accessibilityRole="header">
          {shell('native.more.children')}
        </Text>
        <Loadable status={childrenStatus} retry={retry}>
          {children.length === 0 ? (
            <Text variant="body" tone="ink2">
              {shell('native.more.noChildren')}
            </Text>
          ) : (
            children.map((c) => <ListRow key={c.id} title={c.name} subtitle={c.sectionLabel ?? c.admissionNo} />)
          )}
        </Loadable>
      </Card>

      <View style={{ gap: 8 }}>
        <Text variant="label">{t('app.language')}</Text>
        <LanguageSwitch />
      </View>

      <Card style={{ paddingVertical: 4 }}>
        <LockSetting />
        <ListRow
          title={privacy('menu.myData')}
          subtitle={shell('native.more.privacyHint')}
          trailing={<ChevronRight color={colors.ink3} size={20} />}
          onPress={() => router.push('/(parent)/more/privacy')}
        />
        <ListRow
          title={privacy('help.title')}
          subtitle={shell('native.more.helpHint')}
          trailing={<ChevronRight color={colors.ink3} size={20} />}
          onPress={openHelp}
        />
      </Card>

      <Text variant="caption" tone="ink3">
        {shell('native.more.version', { version })}
      </Text>
      <Button tone="secondary" label={t('app.signOut')} loading={leaving} onPress={() => void leave()} />
    </Screen>
  )
}
