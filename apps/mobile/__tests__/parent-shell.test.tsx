// Parent redesign, lane P0: the common tab header, Profile & settings (the old More), parent text in Hindi, Kannada and
// Telugu, and the header and tab bar at 200% font size.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { render } from '@testing-library/react-native'
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library'
import { Dimensions, StyleSheet, type TextStyle } from 'react-native'
import type { TestInstance } from 'test-renderer'
import type { Lang } from '@shared/locales'
import { translate } from '@shared/i18n/translate'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { childLine, greetingKey } from '../src/components/parent/ParentHeader'
import { usePendingLink } from '../src/notificationTaps'
import { pType } from '../src/parentTheme'
import { usePrefs } from '../src/store/prefs'
import type { Script } from '../src/theme'
import { ScriptContext } from '../src/ui'
import { initialsOf, PText, washGeometry } from '../src/ui/parent'
import { TAB_LABEL_MIN_SCALE, tabLabelLines } from '../src/ui/parent/FloatingTabBar'
import { appTokens, fakeServer } from './helpers/fakeServer'

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(),
}))
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({ type: 'dismiss' })) }))

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }

jest.setTimeout(40_000)

type Kid = { id: string; name: string; section: { id: string; label: string } }
const RAHUL: Kid = { id: 'c1', name: 'Rahul Sharma', section: { id: 'sec-10a', label: '10-A' } }
const ANANYA: Kid = { id: 'c2', name: 'Ananya Sharma', section: { id: 'sec-6b', label: '6-B' } }

function student(kid: Kid, i: number) {
  const [first, ...rest] = kid.name.split(' ')
  return {
    id: kid.id,
    admissionNo: `APS-${i + 1}`,
    firstName: first,
    lastName: rest.join(' '),
    dob: '2012-01-01',
    gender: 'male',
    house: null,
    apaarId: null,
    status: 'active',
    enrolment: {
      id: `enr-${kid.id}`,
      sectionId: kid.section.id,
      section: { id: kid.section.id, className: '10', sectionName: 'A', label: kid.section.label },
      rollNo: 12,
      startsOn: '2026-04-01',
    },
    guardians: [],
    lastNoteOn: null,
    createdAt: '2026-04-01T00:00:00Z',
  }
}

let server: ReturnType<typeof fakeServer>

async function serve(kids: Kid[], language: Lang = 'en') {
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  usePrefs.setState({ language, school: AARAMBH, role: 'parent', roles: ['parent'], selectedChildId: null })
  await saveTokens(appTokens(1, 'parent'))
  server = fakeServer()
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u1', name: 'Suresh Sharma', phone: '9876543210', email: null },
      school: AARAMBH,
      roles: [{ role: 'parent', scope: 'own_children' }],
      activeRole: 'parent',
      staff: null,
      children: kids.map((k, i) => ({ id: k.id, admissionNo: `APS-${i + 1}`, name: k.name })),
      permissions: {},
      session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
      today: '2026-12-05',
    },
  }))
  server.on('GET', '/v1/students', () => ({
    status: 200,
    body: { items: kids.map(student), total: kids.length, page: 1, limit: 100 },
  }))
  // The bell and the Inbox badge: 2 unread circulars and 1 unread message.
  server.on('GET', '/v1/circulars/inbox', () => ({ status: 200, body: { entries: [], unread: 2 } }))
  server.on('GET', '/v1/threads', () => ({
    status: 200,
    body: {
      canMessageNow: true,
      threads: [
        {
          id: 'th1',
          student: { id: 'c1', admissionNo: 'APS-1', firstName: 'Rahul', lastName: 'Sharma', sectionLabel: '10-A' },
          staff: { id: 's1', employeeId: 'T1', name: 'Priya Sharma' },
          guardian: null,
          messages: [],
          unread: 1,
          lastMessageAt: null,
          waiting: false,
        },
      ],
    },
  }))
  globalThis.fetch = server.fetch as unknown as typeof fetch
}

afterEach(() => {
  queryClient.clear()
  usePendingLink.setState({ link: null })
  jest.restoreAllMocks()
})

const flat = (node: TestInstance) => (StyleSheet.flatten(node.props.style) ?? {}) as TextStyle
/** Every host Text under a node. */
const textsUnder = (node: TestInstance) => node.queryAll((n) => n.type === 'Text')

describe('Profile & settings (the old More)', () => {
  it('lists every item More had: details, children, language, unlock, privacy, help, sign-out and version', async () => {
    await serve([RAHUL, ANANYA])
    // From Home (the launch gate's own route), through the header avatar, as a parent opens it.
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Profile & settings' }))
    await waitFor(() => expect(r.getPathname()).toBe('/more'))
    expect(await screen.findByRole('header', { name: 'Profile & settings' })).toBeTruthy()
    expect(screen.getByText('Aarambh Public School')).toBeTruthy()
    expect(await screen.findByText('Suresh Sharma')).toBeTruthy()
    expect(screen.getByText('Phone: 9876543210')).toBeTruthy()
    // Children, with the selected one marked and the other one tap away.
    expect(await screen.findByRole('text', { name: 'Rahul Sharma, 10-A, Selected' })).toBeTruthy()
    const ananya = screen.getByRole('button', { name: 'Ananya Sharma, 6-B, Switch' })
    // Language: the four languages, English chosen.
    expect(screen.getByText('Language')).toBeTruthy()
    expect(screen.getAllByRole('radio').map((n) => n.props.accessibilityLabel)).toEqual([
      'English',
      'हिन्दी',
      'ಕನ್ನಡ',
      'తెలుగు',
    ])
    // Unlock with fingerprint or face (shown where the phone can do it).
    expect(await screen.findByRole('switch', { name: 'Unlock with fingerprint or face' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^My data and privacy/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Help/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(screen.getByText(/^Version /)).toBeTruthy()

    // Switching child from Profile selects that child.
    await fireEvent.press(ananya)
    expect(usePrefs.getState().selectedChildId).toBe('c2')
    expect(r.getPathname()).toBe('/more')
    // (Opening Privacy from here, at its old /more/privacy path, is privacy.test.tsx's openPrivacy.)
  })

  it('back from Profile returns to the tab it was opened from', async () => {
    await serve([RAHUL])
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Profile & settings' }))
    await waitFor(() => expect(r.getPathname()).toBe('/more'))
    await fireEvent.press(await screen.findByRole('button', { name: 'Back' }))
    await waitFor(() => expect(r.getPathname()).toBe('/'))
    expect(screen.getByTestId('floating-tab-bar')).toBeTruthy()
  })
})

describe('the tab header', () => {
  it('switcher, leave and bell: the switcher changes child, leave opens the sheet, the bell opens the Inbox', async () => {
    await serve([RAHUL, ANANYA])
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    const header = screen.getByTestId('parent-header')
    expect(within(header).getByText('Rahul · 10-A')).toBeTruthy()

    // Child switcher.
    await fireEvent.press(within(header).getByRole('button', { name: 'Viewing Rahul Sharma. Switch child' }))
    expect(await screen.findByText('Your children')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: /^Ananya Sharma, 6-B/ }))
    expect(usePrefs.getState().selectedChildId).toBe('c2')
    expect(await screen.findByRole('button', { name: 'Viewing Ananya Sharma. Switch child' })).toBeTruthy()

    // Apply leave, for the child now selected.
    await fireEvent.press(screen.getByRole('button', { name: 'Apply leave for Ananya Sharma' }))
    expect(await screen.findByText('For Ananya Sharma')).toBeTruthy()
    await fireEvent.press(screen.getAllByRole('button', { name: 'Close' })[0]!)

    // The bell carries the unread count and opens the Inbox.
    const bell = await screen.findByRole('button', { name: 'Notifications, 3 unread' })
    await fireEvent.press(bell)
    await waitFor(() => expect(r.getPathname()).toBe('/inbox'))
  })

  it('with one child the name is plain text, not a switcher', async () => {
    await serve([RAHUL])
    await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    const header = screen.getByTestId('parent-header')
    expect(await within(header).findByText('Rahul · 10-A')).toBeTruthy()
    expect(within(header).queryByRole('button', { name: /Switch child/ })).toBeNull()
  })

  it('greets by the hour and writes the child as "First · Class"', () => {
    expect(greetingKey(8)).toBe('native.parent.greeting.morning')
    expect(greetingKey(13)).toBe('native.parent.greeting.afternoon')
    expect(greetingKey(19)).toBe('native.parent.greeting.evening')
    expect(childLine('Ananya Sharma', '6-B')).toBe('Ananya · 6-B')
    expect(childLine('Ananya Sharma', null)).toBe('Ananya')
    expect(initialsOf('Rahul Sharma')).toBe('RS')
    expect(initialsOf('राहुल')).toBe('र')
    expect(initialsOf('  ')).toBe('?')
  })

  it('at normal font the tab labels keep one line, and the wrap rule switches on above 115%', () => {
    expect(tabLabelLines(1)).toBe(1)
    expect(tabLabelLines(1.15)).toBe(1)
    expect(tabLabelLines(1.3)).toBe(2)
    expect(tabLabelLines(2)).toBe(2)
    expect(TAB_LABEL_MIN_SCALE).toBeGreaterThanOrEqual(0.85)
  })

  it('200% font: the header and tab bar wrap or cap their text instead of clipping, and keep 48 dp buttons', async () => {
    jest.spyOn(Dimensions, 'get').mockImplementation(() => ({ width: 360, height: 780, scale: 3, fontScale: 2 }))
    await serve([RAHUL, ANANYA])
    await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    const header = screen.getByTestId('parent-header')
    // Header text is never cut to a number of lines: the greeting and the name wrap.
    for (const node of textsUnder(header)) expect(node.props.numberOfLines).toBeUndefined()
    // The two round buttons keep their size and never shrink off the row.
    for (const name of ['Apply leave for Rahul Sharma', 'Notifications, 3 unread']) {
      const button = await within(header).findByRole('button', { name })
      expect(flat(button)).toMatchObject({ width: 48, height: 48 })
    }
    // Tab labels follow the font only to 130%, so four labels always fit one line; the tabs stay 48 dp or more.
    const bar = screen.getByTestId('floating-tab-bar')
    const tabs = within(bar).getAllByRole('button')
    expect(tabs).toHaveLength(4)
    for (const tab of tabs) expect(Number(flat(tab).minHeight)).toBeGreaterThanOrEqual(48)
    const labels = textsUnder(bar).filter((n) => n.props.maxFontSizeMultiplier === 1.3)
    expect(labels).toHaveLength(4)
    // …and a long Indic label on a narrow phone shrinks only a little (to 85% at most), and at an enlarged font may
    // take a second line: it wraps rather than ending in "…".
    for (const label of labels) {
      expect(label.props.adjustsFontSizeToFit).toBe(true)
      expect(label.props.minimumFontScale).toBeGreaterThanOrEqual(0.85)
      expect(label.props.numberOfLines).toBe(2)
    }
  })
})

describe('parent text in Hindi, Kannada and Telugu', () => {
  const NOTO: Record<Exclude<Script, 'latin'>, RegExp> = {
    devanagari: /^NotoSansDevanagari_/,
    kannada: /^NotoSansKannada_/,
    telugu: /^NotoSansTelugu_/,
  }

  it('PText draws Latin in the parent families and Indic scripts in their Noto faces, untracked and taller', async () => {
    await render(
      <>
        <PText variant="display">Display</PText>
        <PText variant="title">Title</PText>
        <PText variant="mono">AY26-0001</PText>
      </>,
    )
    expect(flat(screen.getByText('Display')).fontFamily).toBe('AfacadFlux_600SemiBold')
    expect(flat(screen.getByText('Title')).fontFamily).toBe('InstrumentSans_600SemiBold')
    expect(flat(screen.getByText('AY26-0001')).fontFamily).toBe('SplineSansMono_500Medium')
    expect(flat(screen.getByText('Display')).letterSpacing).toBe(-0.4)

    for (const [script, face] of Object.entries(NOTO) as [Exclude<Script, 'latin'>, RegExp][]) {
      const view = await render(
        <ScriptContext.Provider value={script}>
          <PText variant="display">{`D-${script}`}</PText>
          <PText variant="bodySm">{`B-${script}`}</PText>
        </ScriptContext.Provider>,
      )
      const display = flat(screen.getByText(`D-${script}`))
      const small = flat(screen.getByText(`B-${script}`))
      expect(display.fontFamily).toMatch(face)
      expect(small.fontFamily).toMatch(face)
      expect(display.letterSpacing).toBe(0)
      expect(Number(small.lineHeight)).toBeGreaterThanOrEqual(pType.bodySm.size * 1.5)
      await view.unmount()
    }
  })

  it.each([
    ['hi', 'devanagari'],
    ['kn', 'kannada'],
    ['te', 'telugu'],
  ] as const)('%s: the tab bar and header draw in the Noto face', async (lang, script) => {
    await serve([RAHUL], lang)
    await renderRouter('./app', { initialUrl: '/(parent)' })
    const bar = await screen.findByTestId('floating-tab-bar')
    const home = within(bar).getByText(translate(lang, 'shell', 'nav.home'))
    expect(flat(home).fontFamily).toMatch(NOTO[script])
    const header = screen.getByTestId('parent-header')
    const greetings = ['morning', 'afternoon', 'evening'].map((p) =>
      translate(lang, 'shell', `native.parent.greeting.${p}`),
    )
    const greeting = textsUnder(header).find((n) => greetings.includes(String(n.props.children)))!
    expect(flat(greeting).fontFamily).toMatch(NOTO[script])
    expect(flat(greeting).letterSpacing).toBe(0)
  })
})

describe('ambient background', () => {
  it('sizes each wash to the farthest corner, as CSS radial-gradient does', () => {
    const [first] = washGeometry(400, 800)
    expect(first!.cx).toBeCloseTo(48)
    expect(first!.cy).toBeCloseTo(48)
    expect(first!.rx).toBeCloseTo(Math.SQRT2 * 0.88 * 400)
    expect(first!.ry).toBeCloseTo(Math.SQRT2 * 0.94 * 800)
  })
})
