// A signed-in hostel warden against the fake API, for the night roll call screens: Boys' Block, the night of
// 7 December 2026, 9:30 PM IST by the server's clock. Aarav (with a guardian) and Kiara (on leave) on the ground floor,
// Dev on the first.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import type { ReactElement } from 'react'
import type { ApiRollcall, ApiRollcallBoarder } from '@shared/hostel-rollcall'
import { clearTokens, saveTokens } from '../../src/api/tokens'
import { resetOutboxForTests, useOutboxState } from '../../src/data/staff/outbox'
import { useRollcallDrafts } from '../../src/data/staff/rollcallDrafts'
import { usePrefs } from '../../src/store/prefs'
import { RoleProvider, ToastProvider } from '../../src/ui'
import { appTokens, fakeServer } from './fakeServer'
import { newClient } from './laneAScreen'

export const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
/** 9:30 PM IST on 7 December 2026: inside the night's window. */
export const NOW = '2026-12-07T16:00:00.000Z'

export const boarder = (id: string, name: string, over: Partial<ApiRollcallBoarder> = {}): ApiRollcallBoarder => ({
  studentId: id,
  name,
  classLabel: '8-A',
  roomNumber: '101',
  bedLabel: 'A',
  mark: null,
  note: null,
  onLeave: false,
  guardian: null,
  ...over,
})

export function rollcall(
  over: Partial<ApiRollcall> = {},
  marks: Record<string, ApiRollcallBoarder['mark']> = {},
): ApiRollcall {
  const b = (x: ApiRollcallBoarder) => ({ ...x, mark: marks[x.studentId] ?? x.mark })
  return {
    buildingId: 'b1',
    buildingName: "Boys' Block",
    night: '2026-12-07',
    status: 'not_taken',
    submittedAt: null,
    submittedByName: null,
    wardenCanEdit: true,
    corrected: false,
    floors: [
      {
        floorId: 'f0',
        name: 'Ground floor',
        boarders: [
          b(boarder('stu-1', 'Aarav K', { guardian: { name: 'Suresh K', phone: '+919876543210' } })),
          b(boarder('stu-2', 'Kiara K', { bedLabel: 'B', onLeave: true, mark: 'on_leave' })),
        ],
      },
      { floorId: 'f1', name: 'First floor', boarders: [b(boarder('stu-3', 'Dev K', { roomNumber: '201' }))] },
    ],
    ...over,
  }
}

/** `me.gate`: /v1/me answers only once it settles (the app still loading); `me.now`: the server's time it gives. */
export async function signedInWarden(
  read: () => ApiRollcall = () => rollcall(),
  me: { gate?: Promise<unknown>; now?: string } = {},
) {
  resetOutboxForTests()
  useRollcallDrafts.getState().clearAll()
  await AsyncStorage.clear()
  await clearTokens()
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'warden', roles: ['warden'], selectedChildId: null })
  await saveTokens(appTokens(1, 'warden'))
  const server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
  server.on('GET', '/v1/me', async () => {
    await me.gate
    return {
      status: 200,
      body: {
        user: { id: 'u-ramu', name: 'Ramu Gowda', phone: null, email: null },
        school: AARAMBH,
        roles: [{ role: 'warden', scope: 'own_hostel' }],
        activeRole: 'warden',
        staff: { id: 'st-ramu', employeeId: 'W1', name: 'Ramu Gowda', designation: 'Warden' },
        children: [],
        permissions: { scope: 'own_hostel', modules: {}, fields: {}, actions: [] },
        session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
        today: '2026-12-07',
        now: me.now ?? NOW,
        hostelBuildingIds: ['b1'],
      },
    }
  })
  server.on('GET', '/v1/hostel/rollcalls/b1/2026-12-07', () => ({ status: 200, body: read() }))
  return server
}

export async function renderScreen(el: ReactElement) {
  const client = newClient()
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RoleProvider role="warden">{el}</RoleProvider>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

export const row = (name: string) => screen.findByRole('button', { name: new RegExp(`^Roll call for ${name}:`) })
export const label = async (name: string) => (await row(name)).props.accessibilityLabel as string
export const signedIn = () =>
  waitFor(() => expect(useOutboxState.getState().identity).toMatchObject({ userId: 'u-ramu' }))
/** The confirm sheet's Submit (the footer's has the same name and opens the sheet). */
export async function submitAll() {
  await fireEvent.press((await screen.findAllByRole('button', { name: 'Submit roll call' }))[0]!)
  await screen.findByText(/Absent \(|Nobody is absent/)
  const buttons = screen.getAllByRole('button', { name: 'Submit roll call' })
  await act(async () => fireEvent.press(buttons[buttons.length - 1]!))
}

export interface SavedItem {
  kind: string
  target: string
  idempotencyKey: string
  ttlMs?: number | null
  body: { marks: unknown[]; submit: boolean; clientId: string; recordedAt: string }
}
