// Lane 3d's accessibility floor, walked on every tab's main screen with data on it (Review Focus 5 is the second
// block): every pressable has a role, a label and a 48 dp target; at 200% font size the attendance register's rows wrap
// rather than clip.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState, Dimensions, StyleSheet, type ViewStyle } from 'react-native'
import type { TestInstance } from 'test-renderer'
import { queryClient } from '../src/api/queryClient'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { usePendingLink } from '../src/notificationTaps'
import { a11yFailures, MIN_TARGET } from './helpers/a11yWalk'
import { openRegister } from './helpers/staffFixtures'
import {
  fieldTeacherServer,
  parentServer,
  principalServer,
  salesExecutiveServer,
  staffServer,
  teacherServer,
} from './helpers/a11yServers'
import { goodDevice } from './helpers/admissionsFixtures'

// The visit flow's camera and location (there is no phone behind Jest).
jest.mock('../src/data/staff/visitDevice', () => ({
  askLocationPermission: jest.fn(),
  askCameraPermission: jest.fn(),
  openCamera: jest.fn(),
  readFix: jest.fn(),
  preparePhoto: jest.fn(),
  deletePhoto: jest.fn(),
  photoExists: jest.fn(),
  keptPhotos: jest.fn(() => []),
  cameraLeftovers: jest.fn(async () => []),
  readPhotoBody: jest.fn(),
  openAppSettings: jest.fn(),
}))
import type { fakeServer } from './helpers/fakeServer'

jest.setTimeout(60_000)

type Server = ReturnType<typeof fakeServer>

beforeEach(() => {
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
})

afterEach(async () => {
  resetOutboxForTests()
  queryClient.clear()
  usePendingLink.setState({ link: null })
  await AsyncStorage.clear()
})

/** Waits until the screen stops asking the server for things (every query answered, nothing loading). */
async function settle(server: Server) {
  let seen = -1
  let quiet = 0
  // waitFor polls (and advances the router's fake timers), so this works with real or fake timers.
  await waitFor(
    () => {
      if (server.calls.length !== seen) {
        seen = server.calls.length
        quiet = 0
        throw new Error('still fetching')
      }
      quiet += 1
      if (quiet < 4) throw new Error('settling')
    },
    { timeout: 15_000 },
  )
}

async function walk(server: Server, url: string, ready: RegExp) {
  await renderRouter('./app', { initialUrl: url })
  await settle(server)
  await waitFor(() => expect(screen.queryAllByText(ready).length).toBeGreaterThan(0))
  await settle(server)
  return a11yFailures(screen.root)
}

const PARENT: [string, string, RegExp][] = [
  ['Home', '/(parent)', /Rahul/],
  ['Attendance', '/(parent)/attendance', /Rahul|Attendance/],
  ['Fees', '/(parent)/fees', /Term 3/],
  ['Learning', '/(parent)/learning', /Exercise hw1/],
  ['Inbox', '/(parent)/inbox', /Circulars/],
  ['More', '/(parent)/more', /Sign out/],
  ['Learning: timetable', '/(parent)/learning?tab=timetable', /Maths|Mathematics/],
  ['Learning: marks', '/(parent)/learning?tab=marks', /Marks|marks/],
  ['Inbox: messages', '/(parent)/inbox?tab=messages', /Priya Sharma/],
  ['Inbox: calendar', '/(parent)/inbox?tab=calendar', /PTM|Sports/],
  ['Inbox: queries', '/(parent)/inbox?tab=queries', /Q-|query/i],
]

const STAFF: Record<'teacher' | 'principal' | 'staff', [string, string, RegExp][]> = {
  teacher: [
    ['Today', '/(staff)', /10-A/],
    ['Attendance', '/(staff)/attendance', /10-A/],
    ['Class', '/(staff)/class', /Quadratic Equations|Real Numbers/],
    ['Marks', '/(staff)/marks', /Mid-term/],
    ['Students', '/(staff)/students', /Rahul/],
    ['Me', '/(staff)/me', /Casual leave/],
    ['Mark register', '/(staff)/attendance/mark?sectionId=sec-10a&period=2', /Aarav/],
    ['Class: homework', '/(staff)/class?tab=homework', /Exercise hw1/],
    ['Me: claims', '/(staff)/me?tab=claims', /CLM-0037/],
    ['Me: payslips', '/(staff)/me?tab=payslips', /Payslip|payslip/],
  ],
  principal: [
    ['Today', '/(staff)', /Ravi Kumar/],
    ['Academics', '/(staff)/academics', /Maths|Mathematics/],
    ['People', '/(staff)/people', /Rahul/],
    ['Money', '/(staff)/money', /Rahul Sharma|10-A/],
    ['People: staff', '/(staff)/people?tab=staff', /Ravi Kumar/],
    ['Academics: exams', '/(staff)/academics?tab=exams', /Unit Test 1/],
    ['Me', '/(staff)/me', /Casual leave/],
  ],
  staff: [
    ['Today', '/(staff)', /Staff meeting|Mary|Priya/],
    ['Me', '/(staff)/me', /Casual leave/],
  ],
}

const SERVERS = { teacher: teacherServer, principal: principalServer, staff: staffServer }

describe('a11y walk: parent tabs', () => {
  it.each(PARENT)('%s: every pressable has a role, a label and a 48 dp target', async (_name, url, ready) => {
    const server = await parentServer()
    expect(await walk(server, url, ready)).toEqual([])
  })
})

describe.each(['teacher', 'principal', 'staff'] as const)('a11y walk: %s tabs', (role) => {
  it.each(STAFF[role])('%s: every pressable has a role, a label and a 48 dp target', async (_name, url, ready) => {
    const server = await SERVERS[role]()
    expect(await walk(server, url, ready)).toEqual([])
  })
})

// The Admissions tab (Phase 4): a sales executive's two tabs, and a teacher with the switch on. Today, My leads, a
// family, and the visit flow's family, consent and outcome steps.
const ADMISSIONS: [string, string, RegExp][] = [
  ['Admissions: Today', '/(staff)/admissions', /New families to visit/],
  ['Admissions: a family', '/admissions/0f9d6a7e-1111-4a5b-8c9d-000000000001', /Call after 6/],
  ['Visit: family', '/admissions/visit', /Child's name/],
  ['Me', '/(staff)/me', /Casual leave/],
]

describe.each([
  ['sales_executive', salesExecutiveServer],
  ['teacher with the admissions switch', fieldTeacherServer],
] as const)('a11y walk: admissions, %s', (_who, serve) => {
  it.each(ADMISSIONS)('%s: every pressable has a role, a label and a 48 dp target', async (_name, url, ready) => {
    const server = await serve()
    expect(await walk(server, url, ready)).toEqual([])
  })

  it('Admissions: My leads', async () => {
    const server = await serve()
    await renderRouter('./app', { initialUrl: '/(staff)/admissions' })
    await settle(server)
    await fireEvent.press(
      (await screen.findAllByRole('tab')).find((el) => (el.props.accessibilityLabel ?? '').startsWith('My leads'))!,
    )
    await screen.findByLabelText('Search families')
    await settle(server)
    expect(a11yFailures(screen.root)).toEqual([])
  })

  it('Visit: consent and outcome steps', async () => {
    const server = await serve()
    goodDevice()
    await renderRouter('./app', { initialUrl: '/admissions/visit?leadId=0f9d6a7e-1111-4a5b-8c9d-000000000001' })
    await settle(server)
    await fireEvent.press(await screen.findByRole('button', { name: 'Continue' }))
    await screen.findByTestId('consent-text')
    expect(a11yFailures(screen.root)).toEqual([])
    await fireEvent.press(screen.getByRole('button', { name: 'Parent agreed' }))
    await screen.findByText('How did the visit go?')
    expect(a11yFailures(screen.root)).toEqual([])
  })
})

/** Every host element under node (itself included). */
const hostsUnder = (node: TestInstance) => [node, ...node.queryAll(() => true)]
const flat = (node: TestInstance) => (StyleSheet.flatten(node.props.style) ?? {}) as ViewStyle

describe('200% font size: the attendance register (Review Focus 5)', () => {
  afterEach(() => jest.restoreAllMocks())

  it('60 students: rows wrap instead of clipping, stay 48 dp targets, and the list is virtualised', async () => {
    jest.spyOn(Dimensions, 'get').mockImplementation(() => ({ width: 360, height: 780, scale: 3, fontScale: 2 }))
    const roster = Array.from({ length: 60 }, (_, i) => ({
      id: `stu-${i + 1}`,
      admissionNo: `A${i + 1}`,
      firstName: `Student ${i + 1}`,
      lastName: 'Venkataramanan',
      rollNo: i + 1,
    }))
    const server = await teacherServer({
      open: () =>
        openRegister({
          roster,
          leave: [],
          prefill: roster.map((s) => ({
            studentId: s.id,
            status: s.rollNo === 7 ? 'halfday' : 'present',
            source: 'default',
          })),
        }),
    })
    await renderRouter('./app', { initialUrl: '/(staff)/attendance/mark?sectionId=sec-10a&period=2' })
    await screen.findByTestId('student-stu-1')
    await settle(server)

    // Virtualised: a 60-student register doesn't mount every row at once.
    const rows = screen.queryAllByTestId(/^student-stu-/)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(60)

    for (const row of rows) {
      const style = flat(row)
      // The status code moves to its own line when the name and code don't fit side by side.
      expect(style.flexWrap).toBe('wrap')
      expect(style.minHeight ?? 0).toBeGreaterThanOrEqual(MIN_TARGET)
      for (const node of hostsUnder(row)) {
        if (node.type === 'Text') {
          // Text follows the phone up to 200% and is never cut to a number of lines.
          expect(node.props.numberOfLines).toBeUndefined()
          expect(node.props.maxFontSizeMultiplier ?? 0).toBeGreaterThanOrEqual(2)
          continue
        }
        // No box around text has a fixed height or width: it grows with the text (minHeight / minWidth only).
        if (node.queryAll((n) => n.type === 'Text').length > 0) {
          const box = flat(node)
          expect(box.height).toBeUndefined()
          expect(box.width).toBeUndefined()
        }
      }
    }
    expect(a11yFailures(screen.root)).toEqual([])

    // The last student is reachable: scrolling the list mounts the rest.
    const list = screen.getByTestId('register-list')
    await fireEvent(list, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 700 } } })
    await fireEvent(list, 'contentSizeChange', 360, 9600)
    await fireEvent.scroll(list, {
      nativeEvent: {
        contentOffset: { x: 0, y: 9000 },
        contentSize: { width: 360, height: 9600 },
        layoutMeasurement: { width: 360, height: 700 },
      },
    })
    expect(await screen.findByTestId('student-stu-60')).toBeTruthy()
  })
})
