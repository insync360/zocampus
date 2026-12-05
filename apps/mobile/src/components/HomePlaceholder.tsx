import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ActivityIndicator, Linking, View } from 'react-native'
import type { MeResponse } from '@shared/auth'
import { api } from '../api/client'
import { useT } from '../i18n'
import { schoolWebAddress, signOut } from '../session'
import { usePrefs } from '../store/prefs'
import { colors } from '../theme'
import { Button, Card, Screen, Text, useToast } from '../ui'
import { LanguageSwitch } from './LanguageSwitch'

export const ME_QUERY_KEY = ['me'] as const

/** Who is signed in (GET /v1/me), for the homes' greeting. */
export function useMe() {
  return useQuery({
    queryKey: ME_QUERY_KEY,
    queryFn: () => api.get<MeResponse>('/v1/me', { currentYear: true }),
  })
}

/**
 * Phase 0's homes: the person's name, then "Coming soon" for parents, or for staff "Use the website for now" with the
 * school's address (their screens arrive in Phase 1). Language and sign-out are here for everyone.
 */
export function HomePlaceholder({ kind }: { kind: 'parent' | 'staff' }) {
  const t = useT('auth')
  const toast = useToast()
  const school = usePrefs((s) => s.school)
  const me = useMe()
  const [leaving, setLeaving] = useState(false)
  const address = schoolWebAddress(me.data?.school.subdomain ?? school?.subdomain ?? '')

  async function leave() {
    setLeaving(true)
    try {
      await signOut()
      toast.show(t('app.signedOut'))
    } finally {
      setLeaving(false)
    }
  }

  return (
    <Screen>
      {me.data ? (
        <Text variant="title" accessibilityRole="header">
          {t('app.home.hello', { name: me.data.user.name })}
        </Text>
      ) : me.isError ? (
        <Card style={{ gap: 12 }}>
          <Text variant="body" tone="bad">
            {t('app.home.loadFailed')}
          </Text>
          <Button tone="secondary" label={t('app.retry')} onPress={() => void me.refetch()} />
        </Card>
      ) : (
        <ActivityIndicator color={colors.brand} accessibilityLabel={t('loading')} />
      )}
      {school ? (
        <Text variant="label" tone="ink3">
          {me.data?.school.name ?? school.name}
        </Text>
      ) : null}

      {kind === 'parent' ? (
        <Card style={{ gap: 8 }}>
          <Text variant="heading">{t('app.home.comingSoon')}</Text>
          <Text variant="body" tone="ink2">
            {t('app.home.comingSoonBody')}
          </Text>
        </Card>
      ) : (
        <Card style={{ gap: 12 }}>
          <Text variant="heading">{t('app.home.useWebsite')}</Text>
          <Text variant="body" tone="ink2">
            {t('app.home.useWebsiteBody')}
          </Text>
          <Text variant="heading" selectable>
            {address}
          </Text>
          <Button tone="secondary" label={t('app.desk.open')} onPress={() => void Linking.openURL(address)} />
        </Card>
      )}

      <View style={{ gap: 8 }}>
        <Text variant="label">{t('app.language')}</Text>
        <LanguageSwitch />
      </View>
      <Button tone="secondary" label={t('app.signOut')} loading={leaving} onPress={() => void leave()} />
    </Screen>
  )
}
