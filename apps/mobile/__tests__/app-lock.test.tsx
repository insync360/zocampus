import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { router } from 'expo-router'
import { useState } from 'react'
import { AppState, BackHandler, Pressable, Text, TextInput } from 'react-native'
import * as WebBrowser from 'expo-web-browser'
import { AppLockGate } from '../src/lock/AppLockGate'
import { LockSetting } from '../src/lock/LockSetting'
import { LOCK_AFTER_BACKGROUND_MS, useLock } from '../src/lock/lockStore'
import { useOpenPendingStaffLink, usePendingLink } from '../src/notificationTaps'
import { abandonFirstScreen } from '../src/reporting'
import { signOut } from '../src/session'
import { acceptWebLink, useWebLinks } from '../src/webLinks'
import { prefsReady, usePrefs } from '../src/store/prefs'
import { Sheet, ToastProvider, useToast } from '../src/ui'

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(),
  isEnrolledAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}))
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({ type: 'dismiss' })) }))
let mockPath = '/'
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  usePathname: () => mockPath,
}))
jest.mock('../src/session', () => ({ signOut: jest.fn(async () => undefined) }))
jest.mock('../src/reporting', () => ({ ...jest.requireActual('../src/reporting'), abandonFirstScreen: jest.fn() }))

configure({ asyncUtilTimeout: 5_000 })

const auth = LocalAuthentication as jest.Mocked<typeof LocalAuthentication>
const OK = { success: true } as const
const CANCELLED = { success: false, error: 'user_cancel' } as const

/** Lets a test ask for the sheet the way a running effect would, even when nothing can be touched. */
let openSheet: () => void = () => undefined
/** Raises a toast from a screen kept mounted under the lock. */
let sayFromUnder: (message: string) => void = () => undefined
let appStateHandler: ((state: string) => void) | null = null
let now = 1_000_000

/** The page behind the lock: says it is mounted and takes a waiting staff link, as the real shells do. */
function Tabs() {
  useOpenPendingStaffLink(['today', 'me'], true)
  useWebLinks()
  const [typed, setTyped] = useState('')
  const [sheet, setSheet] = useState(false)
  openSheet = () => setSheet(true)
  const toast = useToast()
  sayFromUnder = (m) => toast.show(m)
  return (
    <>
      <Text>tabs are open</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="open sheet" onPress={() => setSheet(true)} />
      <Sheet visible={sheet} onClose={() => setSheet(false)} title="A sheet">
        <Text>sheet body</Text>
      </Sheet>
      <TextInput accessibilityLabel="note" value={typed} onChangeText={setTyped} />
    </>
  )
}

function app() {
  return (
    <ToastProvider>
      <AppLockGate>
        <Tabs />
      </AppLockGate>
    </ToastProvider>
  )
}

beforeEach(async () => {
  jest.clearAllMocks()
  await prefsReady()
  usePrefs.setState({ lockEnabled: false })
  useLock.setState({ locked: true, notice: false, backgroundedAt: null })
  usePendingLink.getState().set(null)
  usePendingLink.setState({ browse: null })
  usePrefs.setState({ school: { subdomain: 'aarambh', name: 'Aarambh Public School' } })
  auth.hasHardwareAsync.mockResolvedValue(true)
  auth.isEnrolledAsync.mockResolvedValue(true)
  auth.authenticateAsync.mockResolvedValue(OK)
  appStateHandler = null
  mockPath = '/'
  now = 1_000_000
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, handler: (s: string) => void) => {
    appStateHandler = handler
    return { remove: jest.fn() }
  }) as unknown as typeof AppState.addEventListener)
})

afterEach(() => jest.restoreAllMocks())

async function goTo(state: 'background' | 'active') {
  await act(async () => {
    appStateHandler?.(state)
  })
}

describe('the setting', () => {
  it('is hidden when the phone has no fingerprint hardware', async () => {
    auth.hasHardwareAsync.mockResolvedValue(false)
    await render(
      <ToastProvider>
        <LockSetting />
      </ToastProvider>,
    )
    await waitFor(() => expect(auth.hasHardwareAsync).toHaveBeenCalled())
    expect(screen.queryByText('Unlock with fingerprint or face')).toBeNull()
  })

  it('is hidden when no fingerprint is enrolled', async () => {
    auth.isEnrolledAsync.mockResolvedValue(false)
    await render(
      <ToastProvider>
        <LockSetting />
      </ToastProvider>,
    )
    await waitFor(() => expect(auth.isEnrolledAsync).toHaveBeenCalled())
    expect(screen.queryByText('Unlock with fingerprint or face')).toBeNull()
  })

  it('is shown, off by default, when the phone has an enrolled fingerprint', async () => {
    await render(
      <ToastProvider>
        <LockSetting />
      </ToastProvider>,
    )
    expect(await screen.findByText('Unlock with fingerprint or face')).toBeTruthy()
    expect(screen.getByRole('switch').props.accessibilityState).toMatchObject({ checked: false })
  })

  it('stays off when the confirming prompt is cancelled', async () => {
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await render(
      <ToastProvider>
        <LockSetting />
      </ToastProvider>,
    )
    await fireEvent.press(await screen.findByRole('switch'))
    await waitFor(() => expect(auth.authenticateAsync).toHaveBeenCalled())
    expect(useLock.getState().enabled).toBe(false)
    expect(usePrefs.getState().lockEnabled).toBe(false)
    expect(await screen.findByText('Fingerprint or face unlock was not turned on.')).toBeTruthy()
  })

  it('turns on after one successful prompt, without locking the person out of this session', async () => {
    await render(
      <ToastProvider>
        <LockSetting />
      </ToastProvider>,
    )
    await fireEvent.press(await screen.findByRole('switch'))
    await waitFor(() => expect(useLock.getState().enabled).toBe(true))
    expect(usePrefs.getState().lockEnabled).toBe(true)
    expect(useLock.getState().locked).toBe(false)
    expect(auth.authenticateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        promptMessage: 'Confirm to turn on fingerprint or face unlock',
        disableDeviceFallback: false,
      }),
    )
  })

  it('turns off again with a press', async () => {
    usePrefs.setState({ lockEnabled: true })
    await render(
      <ToastProvider>
        <LockSetting />
      </ToastProvider>,
    )
    await fireEvent.press(await screen.findByRole('switch'))
    await waitFor(() => expect(useLock.getState().enabled).toBe(false))
    expect(usePrefs.getState().lockEnabled).toBe(false)
  })
})

describe('the lock', () => {
  it('does nothing when unlock is off', async () => {
    await render(app())
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    expect(auth.authenticateAsync).not.toHaveBeenCalled()
  })

  it('locks a cold start and mounts the tabs only after a successful prompt', async () => {
    usePrefs.setState({ lockEnabled: true })
    let finish: (r: typeof OK) => void = () => undefined
    auth.authenticateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve as typeof finish)))
    await render(app())
    expect(await screen.findByText('ZoCampus is locked')).toBeTruthy()
    expect(screen.queryByText('tabs are open')).toBeNull()
    expect(auth.authenticateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ promptMessage: 'Unlock ZoCampus', disableDeviceFallback: false }),
    )
    await act(async () => finish(OK))
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    expect(screen.queryByText('ZoCampus is locked')).toBeNull()
  })

  it('drops the first_screen trace when a cold start opens on the lock (review N1)', async () => {
    usePrefs.setState({ lockEnabled: true })
    await render(app())
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    expect(abandonFirstScreen).toHaveBeenCalled()
  })

  it('keeps the first_screen trace when unlock is off, and a later relock does not touch it', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    await goTo('background')
    now += 61_000
    let finish: (r: typeof CANCELLED) => void = () => undefined
    auth.authenticateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve as typeof finish)))
    await goTo('active')
    expect(await screen.findByText('ZoCampus is locked')).toBeTruthy()
    expect(abandonFirstScreen).not.toHaveBeenCalled()
    await act(async () => finish(CANCELLED))
  })

  it('does not lock after 30 seconds in the background, and does after 61', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    expect(LOCK_AFTER_BACKGROUND_MS).toBe(60_000)

    await goTo('background')
    now += 30_000
    await goTo('active')
    expect(screen.getByText('tabs are open')).toBeTruthy()
    expect(auth.authenticateAsync).not.toHaveBeenCalled()

    await goTo('background')
    now += 61_000
    let finish: (r: typeof CANCELLED) => void = () => undefined
    auth.authenticateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve as typeof finish)))
    await goTo('active')
    expect(await screen.findByText('ZoCampus is locked')).toBeTruthy()
    expect(screen.queryByText('tabs are open')).toBeNull()
    await act(async () => finish(CANCELLED)) // let the prompt end, as the phone always does
  })

  it('keeps the lock screen after a cancelled prompt, offers Try again, and does not sign out', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await render(app())
    const again = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByText('ZoCampus is locked')).toBeTruthy()
    expect(screen.queryByText('tabs are open')).toBeNull()
    expect(signOut).not.toHaveBeenCalled()
    expect(usePrefs.getState().lockEnabled).toBe(true)

    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(again)
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    expect(auth.authenticateAsync).toHaveBeenCalledTimes(2)
  })

  it('runs the normal sign-out from the lock screen', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await render(app())
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
  })

  it('turns unlock off with a notice when the phone no longer has a fingerprint, and never locks the person out', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.isEnrolledAsync.mockResolvedValue(false)
    await render(app())
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    expect(
      screen.getByText('Fingerprint or face unlock was turned off. This phone has no fingerprint or face set up.'),
    ).toBeTruthy()
    expect(usePrefs.getState().lockEnabled).toBe(false)
    expect(useLock.getState().enabled).toBe(false)
    expect(auth.authenticateAsync).not.toHaveBeenCalled()
  })

  it('opens a link that arrived while locked only after unlock', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    usePendingLink.getState().set('/staff?messages=open')
    await render(app())
    await screen.findByRole('button', { name: 'Try again' })
    expect(router.push).not.toHaveBeenCalled()
    expect(usePendingLink.getState().link).toBe('/staff?messages=open')

    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1))
    expect(usePendingLink.getState().link).toBeNull()
  })

  it('turns unlock off when the person signs out, so the next person on a shared phone starts clean', async () => {
    usePrefs.setState({ lockEnabled: true })
    expect(useLock.getState().enabled).toBe(true)
    usePrefs.getState().clearSession()
    expect(usePrefs.getState().lockEnabled).toBe(false)
    expect(useLock.getState().enabled).toBe(false)
  })

  it('keeps what the person was typing across a relock (the navigator stays mounted under the lock)', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    await fireEvent.changeText(await screen.findByLabelText('note'), 'half a register')

    await goTo('background')
    now += 61_000
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await goTo('active')
    const again = await screen.findByRole('button', { name: 'Try again' })
    // Still mounted underneath, but hidden from TalkBack and not reachable.
    expect(screen.queryByDisplayValue('half a register')).toBeNull()
    expect(screen.getByDisplayValue('half a register', { includeHiddenElements: true })).toBeTruthy()

    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(again)
    expect(await screen.findByDisplayValue('half a register')).toBeTruthy()
    expect(screen.queryByText('ZoCampus is locked')).toBeNull()
  })

  it('does not open a tap that arrives before the app is foregrounded after a long absence, until unlock', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    await screen.findByText('tabs are open')

    await goTo('background')
    now += 61_000
    // Android delivers the tap before AppState goes active.
    await act(async () => usePendingLink.getState().set('/staff?messages=open'))
    expect(router.push).not.toHaveBeenCalled()

    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await goTo('active')
    await screen.findByRole('button', { name: 'Try again' })
    expect(router.push).not.toHaveBeenCalled()
    expect(usePendingLink.getState().link).toBe('/staff?messages=open')

    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1))
  })

  it('opens that tap straight away after a short switch', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    await screen.findByText('tabs are open')
    await goTo('background')
    await act(async () => usePendingLink.getState().set('/staff?messages=open'))
    expect(router.push).not.toHaveBeenCalled()
    now += 10_000
    await goTo('active')
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1))
  })

  it('after a sign-out from the lock screen, goes to sign-in once the app has mounted', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    ;(signOut as jest.Mock).mockImplementationOnce(async () => {
      usePrefs.getState().clearSession()
    })
    await render(app())
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/sign-in'))
  })

  it('does not turn unlock off when the phone throws while being asked; it goes to the prompt', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.isEnrolledAsync.mockRejectedValue(new Error('activity not ready'))
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await render(app())
    await screen.findByRole('button', { name: 'Try again' })
    expect(auth.authenticateAsync).toHaveBeenCalled()
    expect(usePrefs.getState().lockEnabled).toBe(true)
  })

  it('ignores the app leaving and returning while the PIN prompt is open, so a slow PIN does not relock', async () => {
    usePrefs.setState({ lockEnabled: true })
    let finish: (r: typeof OK) => void = () => undefined
    auth.authenticateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve as typeof finish)))
    await render(app())
    await screen.findByText('ZoCampus is locked')
    await goTo('background') // Android 10 and below: the PIN screen is another activity
    now += 100_000
    await act(async () => finish(OK))
    await goTo('active')
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    expect(screen.queryByText('ZoCampus is locked')).toBeNull()
    expect(auth.authenticateAsync).toHaveBeenCalledTimes(1)
  })

  it('hosts the relock layer in its own full-screen Modal, so it stacks above any open sheet', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    await screen.findByText('tabs are open')
    expect(screen.queryByTestId('app-lock-modal', { includeHiddenElements: true })).toBeNull()

    await goTo('background')
    now += 61_000
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await goTo('active')
    await screen.findByRole('button', { name: 'Try again' })
    const modal = screen.getByTestId('app-lock-modal', { includeHiddenElements: true })
    expect(modal.props).toMatchObject({
      visible: true,
      transparent: false,
      statusBarTranslucent: true,
      animationType: 'none',
    })
    expect(typeof modal.props.onRequestClose).toBe('function')
  })

  it('does not present a sheet that is asked for while locked, until unlock', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    await screen.findByText('tabs are open')
    await goTo('background')
    now += 61_000
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await goTo('active')
    await screen.findByRole('button', { name: 'Try again' })

    // Under the lock nothing can be touched, so ask for the sheet the way a running effect would.
    await act(async () => openSheet())
    expect(screen.queryByText('sheet body', { includeHiddenElements: true })).toBeNull()

    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('sheet body')).toBeTruthy()
  })

  it('keeps a sheet that was already open when the lock came, under the lock layer', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    await fireEvent.press(await screen.findByLabelText('open sheet'))
    expect(await screen.findByText('sheet body')).toBeTruthy()
    await goTo('background')
    now += 61_000
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await goTo('active')
    await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByText('sheet body', { includeHiddenElements: true })).toBeTruthy()
  })

  it('swallows the Back key while locked, and lets it through again after unlock', async () => {
    const remove = jest.fn()
    const handlers: Array<() => boolean> = []
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation(((_e: string, h: () => boolean) => {
      handlers.push(h)
      return { remove }
    }) as unknown as typeof BackHandler.addEventListener)
    usePrefs.setState({ lockEnabled: true })
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await render(app())
    await screen.findByRole('button', { name: 'Try again' })
    expect(handlers).toHaveLength(1)
    expect(handlers[0]!()).toBe(true)

    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('tabs are open')
    expect(remove).toHaveBeenCalled()
  })

  it('holds a toast raised while locked and shows it after unlock', async () => {
    function Chatty() {
      const toast = useToast()
      return <Pressable accessibilityLabel="chat" onPress={() => toast.show('Couldn’t submit attendance', 'error')} />
    }
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: true })
    await render(
      <ToastProvider>
        <Chatty />
      </ToastProvider>,
    )
    await fireEvent.press(screen.getByLabelText('chat'))
    expect(screen.queryByText('Couldn’t submit attendance')).toBeNull()
    await act(async () => useLock.setState({ locked: false }))
    expect(await screen.findByText('Couldn’t submit attendance')).toBeTruthy()
  })

  it('drops a held toast when the person signs out, so the next person never sees it', async () => {
    function Chatty() {
      const toast = useToast()
      return <Pressable accessibilityLabel="chat" onPress={() => toast.show('private message')} />
    }
    usePrefs.setState({ lockEnabled: true, role: 'teacher' })
    useLock.setState({ locked: true })
    await render(
      <ToastProvider>
        <Chatty />
      </ToastProvider>,
    )
    await fireEvent.press(screen.getByLabelText('chat'))
    await act(async () => usePrefs.getState().clearSession())
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByText('private message')).toBeNull()
  })

  it('holds a school web link that arrives while locked, and opens it after unlock', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await render(app())
    await screen.findByRole('button', { name: 'Try again' })
    await act(async () => void acceptWebLink('https://aarambh.staging.zocampus.in/staff?messages=open'))
    expect(router.push).not.toHaveBeenCalled()
    expect(usePendingLink.getState().link).toBe('/staff?messages=open')

    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1))
  })

  it('holds a link that needs the browser, or the other-school screen, until unlock', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    await screen.findByText('tabs are open')
    await goTo('background')
    now += 61_000
    await act(async () => {
      acceptWebLink('https://staging.zocampus.in/privacy') // not a school: an in-app browser tab
      acceptWebLink('https://other.staging.zocampus.in/staff?messages=open') // another school: the mismatch screen
    })
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled()
    expect(router.push).not.toHaveBeenCalled()

    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    await goTo('active')
    await screen.findByRole('button', { name: 'Try again' })
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled()
    expect(router.push).not.toHaveBeenCalled()

    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://staging.zocampus.in/privacy'))
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/link-other-school' })),
    )
  })

  it('keeps the lock layer up until the app is on the sign-in route, so the last screen is never shown', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    ;(signOut as jest.Mock).mockImplementationOnce(async () => {
      usePrefs.getState().clearSession()
    })
    let lockShownAtReplace: boolean | null = null
    ;(router.replace as jest.Mock).mockImplementation(() => {
      lockShownAtReplace = screen.queryByText('ZoCampus is locked', { includeHiddenElements: true }) !== null
    })
    await render(app())
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/sign-in'))
    expect(lockShownAtReplace).toBe(true)
    // Not a timer: still up well after the replace, until the route really is sign-in.
    await act(async () => void (await new Promise((r) => setTimeout(r, 400))))
    expect(screen.queryByText('ZoCampus is locked', { includeHiddenElements: true })).not.toBeNull()
    mockPath = '/sign-in'
    await screen.rerender(app())
    await waitFor(() => expect(screen.queryByText('ZoCampus is locked', { includeHiddenElements: true })).toBeNull())
  })

  it('lets the lock screen work again when signing out fails', async () => {
    usePrefs.setState({ lockEnabled: true })
    auth.authenticateAsync.mockResolvedValue(CANCELLED)
    ;(signOut as jest.Mock).mockRejectedValueOnce(new Error('keystore'))
    await render(app())
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign out' }))
    auth.authenticateAsync.mockResolvedValue(OK)
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('tabs are open')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('ZoCampus is locked', { includeHiddenElements: true })).toBeNull())
  })

  it('shows the unlock-turned-off notice, not a toast that was held while locked', async () => {
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: false })
    await render(app())
    await screen.findByText('tabs are open')
    await goTo('background')
    now += 61_000
    let enrolled: (v: boolean) => void = () => undefined
    auth.isEnrolledAsync.mockReturnValue(new Promise((resolve) => (enrolled = resolve)))
    await goTo('active')
    await act(async () => sayFromUnder('held while locked'))
    await act(async () => enrolled(false))
    expect(
      await screen.findByText(
        'Fingerprint or face unlock was turned off. This phone has no fingerprint or face set up.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText('held while locked')).toBeNull()
  })

  it('does not relock right after turning unlock on when the confirming PIN took over a minute', async () => {
    await render(app())
    await screen.findByText('tabs are open')
    let finish: (r: typeof OK) => void = () => undefined
    auth.authenticateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve as typeof finish)))
    const enabling = useLock.getState().enable()
    await waitFor(() => expect(auth.authenticateAsync).toHaveBeenCalled())
    await goTo('background')
    now += 100_000
    await act(async () => finish(OK))
    await enabling
    auth.authenticateAsync.mockResolvedValue(CANCELLED) // a wrongly engaged lock would stay up
    await goTo('active')
    expect(useLock.getState().enabled).toBe(true)
    expect(useLock.getState().locked).toBe(false)
    expect(screen.getByText('tabs are open')).toBeTruthy()
  })
})
