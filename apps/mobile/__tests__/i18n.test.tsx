import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, render, screen } from '@testing-library/react-native'
import { Text } from 'react-native'
import { useT } from '../src/i18n'
import { createPrefsStore, usePrefs } from '../src/store/prefs'

function Title() {
  const t = useT('auth')
  return <Text>{t('signIn')}</Text>
}

beforeEach(async () => {
  await AsyncStorage.clear()
})

describe('useT', () => {
  it('useT renders Kannada after language switch', async () => {
    await render(<Title />)
    expect(screen.getByText('Sign in')).toBeTruthy()
    await act(async () => usePrefs.getState().setLanguage('kn'))
    expect(screen.getByText('ಸೈನ್ ಇನ್ ಮಾಡಿ')).toBeTruthy()
    await act(async () => usePrefs.getState().setLanguage('en'))
  })

  it('useT renders Telugu after language switch', async () => {
    await render(<Title />)
    await act(async () => usePrefs.getState().setLanguage('te'))
    expect(screen.getByText('సైన్ ఇన్ చేయండి')).toBeTruthy()
    await act(async () => usePrefs.getState().setLanguage('en'))
  })

  it('fills placeholders', async () => {
    function Line() {
      const t = useT('auth')
      return <Text>{t('toSchool', { school: 'Aarambh' })}</Text>
    }
    await render(<Line />)
    expect(screen.getByText('Sign in to Aarambh')).toBeTruthy()
  })
})

describe('prefs', () => {
  it('deviceId is stable across reloads', async () => {
    const first = createPrefsStore()
    await first.persist.rehydrate()
    const id = first.getState().deviceId
    expect(id).toMatch(/^[0-9a-f-]{36}$/)

    // A second launch: a new store starts with a fresh random id, and the saved one replaces it.
    const second = createPrefsStore()
    expect(second.getState().deviceId).not.toBe(id)
    await second.persist.rehydrate()
    expect(second.getState().deviceId).toBe(id)

    const third = createPrefsStore()
    await third.persist.rehydrate()
    expect(third.getState().deviceId).toBe(id)
  })

  it('remembers the language and the school', async () => {
    const first = createPrefsStore()
    await first.persist.rehydrate()
    first.getState().setLanguage('hi')
    first.getState().setSchool({ subdomain: 'aarambh', name: 'Aarambh Public School' })
    const second = createPrefsStore()
    await second.persist.rehydrate()
    expect(second.getState().language).toBe('hi')
    expect(second.getState().school).toEqual({ subdomain: 'aarambh', name: 'Aarambh Public School' })
  })
})
