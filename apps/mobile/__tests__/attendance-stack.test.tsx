// The Attendance tab is a stack (lane T1, fix round 1): a register opens on top of the history, back returns to the
// history, and leaving a register unmounts it, so the next register opens with its own marks (and its own key).
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { router } from 'expo-router'
import { AppState } from 'react-native'
import { queryClient } from '../src/api/queryClient'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { openRegister, signedInStaff } from './helpers/staffFixtures'

jest.setTimeout(60_000)

const ALL_ON = {
  adm: true,
  stu: true,
  att: true,
  aca: true,
  fin: true,
  hr: true,
  com: true,
  ops: true,
  rep: true,
  ai: true,
}

beforeEach(() => {
  queryClient.clear()
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
})

afterEach(() => {
  resetOutboxForTests()
  queryClient.clear()
})

const row = (name: string) => screen.findByRole('button', { name: new RegExp(`^Attendance for ${name}:`) })

describe('attendance stack', () => {
  it('back from a register returns to the history, and the next register starts fresh', async () => {
    const server = await signedInStaff()
    server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
    server.on('GET', '/v1/school', () => ({
      status: 200,
      body: {
        name: 'Aarambh Public School',
        subdomain: 'aarambh',
        lifecycleState: 'live',
        readOnly: false,
        isDemo: false,
        testMode: null,
        paymentMode: 'live',
        modules: ALL_ON,
        available: ALL_ON,
        menus: {},
      },
    }))
    server.on('GET', '/v1/attendance/registers/open', (call) => ({
      status: 200,
      body: /period=2/.test(call.query) ? openRegister() : openRegister({ period: null }),
    }))
    await renderRouter('./app', { initialUrl: '/(staff)' })
    await fireEvent.press(await screen.findByRole('button', { name: /^Attendance/ }))

    // The history, with today's two registers to mark.
    expect(await screen.findByText('Class registers')).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: /^10-A · Daily register/ }))
    expect(await screen.findByRole('header', { name: '10-A · Daily register' })).toBeTruthy()
    await fireEvent.press(await row('Aarav K'))
    expect((await row('Aarav K')).props.accessibilityLabel).toBe('Attendance for Aarav K: Absent')

    await act(async () => router.back())
    await waitFor(() => expect(screen.queryByRole('header', { name: '10-A · Daily register' })).toBeNull())
    expect(screen.getByText('Class registers')).toBeTruthy()

    // The period register opens with its own prefill.
    await fireEvent.press(await screen.findByRole('button', { name: /^10-A · Period 2 · Maths/ }))
    expect(await screen.findByRole('header', { name: '10-A · Maths · Period 2' })).toBeTruthy()
    expect((await row('Aarav K')).props.accessibilityLabel).toBe('Attendance for Aarav K: Present')

    // And the morning register again: fresh, not the Absent tapped before leaving it.
    await act(async () => router.back())
    await fireEvent.press(await screen.findByRole('button', { name: /^10-A · Daily register/ }))
    expect(await screen.findByRole('header', { name: '10-A · Daily register' })).toBeTruthy()
    expect((await row('Aarav K')).props.accessibilityLabel).toBe('Attendance for Aarav K: Present')
  })
})
