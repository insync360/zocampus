import { router } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { SCHOOL_LOOKUP_MAX, SCHOOL_LOOKUP_MIN, SchoolLookupResult } from '@shared/app-auth'
import { publicApi } from '../../src/api/client'
import { LanguageSwitch } from '../../src/components/LanguageSwitch'
import { authErrorMessage } from '../../src/errors'
import { useT } from '../../src/i18n'
import { changeSchool } from '../../src/session'
import { colors } from '../../src/theme'
import { Card, ListRow, Screen, Text, TextField } from '../../src/ui'

/** Wait this long after the last key before searching, so typing a name makes one request, not one per letter. */
export const SEARCH_DEBOUNCE_MS = 300

type School = SchoolLookupResult['schools'][number]

export default function FindSchool() {
  const t = useT('auth')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<School[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Only the latest search may fill the list: an older, slower answer is dropped.
  const latest = useRef(0)

  useEffect(() => {
    const q = query.trim()
    latest.current += 1
    const id = latest.current
    if (q.length < SCHOOL_LOOKUP_MIN) {
      setResults(null)
      setSearching(false)
      setError(null)
      return undefined
    }
    const timer = setTimeout(() => {
      setSearching(true)
      publicApi
        .get('/v1/schools/lookup', { query: { q: q.slice(0, SCHOOL_LOOKUP_MAX) } })
        .then((body) => {
          if (id !== latest.current) return
          setResults(SchoolLookupResult.parse(body).schools)
          setError(null)
        })
        .catch((e: unknown) => {
          if (id === latest.current) setError(authErrorMessage(t, e))
        })
        .finally(() => {
          if (id === latest.current) setSearching(false)
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query, t])

  async function choose(school: School) {
    await changeSchool({ subdomain: school.subdomain, name: school.name })
    router.replace('/sign-in')
  }

  return (
    <Screen>
      <LanguageSwitch />
      <View style={{ gap: 4 }}>
        <Text variant="title" accessibilityRole="header">
          {t('app.school.title')}
        </Text>
        <Text variant="body" tone="ink2">
          {t('app.school.subtitle')}
        </Text>
      </View>
      <TextField
        label={t('app.school.searchLabel')}
        value={query}
        onChangeText={setQuery}
        autoCapitalize="words"
        autoFocus
        maxLength={SCHOOL_LOOKUP_MAX}
        returnKeyType="search"
        error={error}
      />
      {searching ? (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <ActivityIndicator color={colors.brand} />
          <Text variant="caption" tone="ink3">
            {t('app.school.searching')}
          </Text>
        </View>
      ) : null}
      {results && results.length > 0 ? (
        <Card style={{ paddingVertical: 4 }}>
          {results.map((s) => (
            <ListRow key={s.subdomain} title={s.name} subtitle={s.town ?? undefined} onPress={() => void choose(s)} />
          ))}
        </Card>
      ) : null}
      {results && results.length === 0 && !searching ? (
        <Text variant="body" tone="ink2" accessibilityLiveRegion="polite">
          {t('app.school.noResults', { query: query.trim() })}
        </Text>
      ) : null}
    </Screen>
  )
}
