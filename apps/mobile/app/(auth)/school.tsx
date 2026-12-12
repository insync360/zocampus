import { router } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { SCHOOL_LOOKUP_MAX, SCHOOL_LOOKUP_MIN, SchoolLookupResult } from '@shared/app-auth'
import { publicApi } from '../../src/api/client'
import { authErrorMessage } from '../../src/errors'
import { useT } from '../../src/i18n'
import { changeSchool } from '../../src/session'
import { pColors, pSpace } from '../../src/parentTheme'
import { GlassCard, iconFor, LanguagePills, PListRow, PScreen, PText, PTextField } from '../../src/ui/parent'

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
    <PScreen keyboardAware>
      <LanguagePills />
      <View style={styles.greeting}>
        <PText variant="display" accessibilityRole="header">
          {t('app.school.title')}
        </PText>
        <PText variant="bodyLg" tone="variant">
          {t('app.school.subtitle')}
        </PText>
      </View>
      <GlassCard style={styles.form}>
        <PTextField
          label={t('app.school.searchLabel')}
          icon={iconFor('school')}
          value={query}
          onChangeText={setQuery}
          autoCapitalize="words"
          autoFocus
          maxLength={SCHOOL_LOOKUP_MAX}
          returnKeyType="search"
          error={error}
        />
        {searching ? (
          <View style={styles.searching}>
            <ActivityIndicator color={pColors.primary} />
            <PText variant="bodySm" tone="variant">
              {t('app.school.searching')}
            </PText>
          </View>
        ) : null}
        {results && results.length > 0 ? (
          <View style={styles.results}>
            {results.map((s) => (
              <PListRow
                key={s.subdomain}
                look="tile"
                title={s.name}
                subtitle={s.town ?? undefined}
                onPress={() => void choose(s)}
              />
            ))}
          </View>
        ) : null}
        {results && results.length === 0 && !searching ? (
          <PText variant="body" tone="variant" accessibilityLiveRegion="polite">
            {t('app.school.noResults', { query: query.trim() })}
          </PText>
        ) : null}
      </GlassCard>
    </PScreen>
  )
}

const styles = StyleSheet.create({
  greeting: { gap: pSpace.sm, paddingTop: pSpace.sm },
  form: { gap: pSpace.lg },
  searching: { flexDirection: 'row', gap: pSpace.sm, alignItems: 'center' },
  results: { gap: pSpace.sm },
})
