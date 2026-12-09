import AsyncStorage from '@react-native-async-storage/async-storage'
import { QueryClientProvider } from '@tanstack/react-query'
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import * as DocumentPicker from 'expo-document-picker'
import { Linking } from 'react-native'
import { formatPay } from '@shared/format'
import type { ApiClaim, ApiLeaveBalance, ApiMyClaims, ApiMyLeave, ApiStaffLeaveRequest } from '@shared/hr'
import { computePayslip, type ApiMyPayslips, type ApiPayslip } from '@shared/payroll'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { StaffMe } from '../src/components/staffMe/StaffMe'
import {
  canCancelLeave,
  claimAmountPaise,
  claimFileProblem,
  claimFileType,
  draftDays,
  leaveApplyProblem,
} from '../src/data/staff/me-hr'
import { usePrefs } from '../src/store/prefs'
import { RoleProvider, ToastProvider } from '../src/ui'
import { fakeServer, appTokens } from './helpers/fakeServer'
import { newClient, pickDate } from './helpers/laneAScreen'

jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }))
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: true, assets: null })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: null })),
}))

configure({ asyncUtilTimeout: 15_000 })
jest.setTimeout(60_000)

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
const TODAY = '2026-12-07' // a Monday
const UPLOAD_URL = 'https://api.staging.zocampus.in/api/upload/r1'
const STAFF = {
  id: 'st1',
  employeeId: 'APS-T-001',
  name: 'Priya Sharma',
  designation: 'Mathematics teacher',
  department: 'Mathematics',
}

const meBody = (role: 'teacher' | 'staff') => ({
  user: { id: 'u1', name: 'Priya Sharma', phone: null, email: null },
  school: AARAMBH,
  roles: [{ role, scope: 'school' }],
  activeRole: role,
  staff: { id: STAFF.id, employeeId: STAFF.employeeId, name: STAFF.name, designation: STAFF.designation },
  children: [],
  permissions: {},
  session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
  today: TODAY,
})

const request = (id: string, over: Partial<ApiStaffLeaveRequest>): ApiStaffLeaveRequest => ({
  id,
  staff: STAFF,
  typeCode: 'CL',
  from: '2026-12-10',
  to: '2026-12-10',
  halfDay: false,
  halfDays: 2,
  paid: true,
  reason: 'Family function',
  status: 'pending',
  appliedAt: '2026-12-05T10:00:00Z',
  appliedOn: '2026-12-05',
  decidedAt: null,
  decidedOn: null,
  decidedBy: null,
  decisionNote: null,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  ...over,
})

const balance = (over: Partial<ApiLeaveBalance> = {}): ApiLeaveBalance => ({
  staffId: STAFF.id,
  typeCode: 'CL',
  entitledHalfDays: 24,
  adjustedHalfDays: 0,
  usedHalfDays: 8,
  availableHalfDays: 16,
  pendingHalfDays: 2,
  ...over,
})

function myLeave(over: Partial<ApiMyLeave> = {}): ApiMyLeave {
  return {
    year: { label: '2026-27', startsOn: '2026-04-01', endsOn: '2027-03-31' },
    today: TODAY,
    types: [
      { code: 'CL', name: 'Casual leave', paid: true, quotaHalfDays: 24, carryForwardMaxHalfDays: 0, sortOrder: 1 },
      {
        code: 'LOP',
        name: 'Leave without pay',
        paid: false,
        quotaHalfDays: null,
        carryForwardMaxHalfDays: 0,
        sortOrder: 4,
      },
    ],
    calendar: { workingDays: [1, 2, 3, 4, 5, 6], holidays: [] },
    staff: STAFF,
    balances: [balance()],
    requests: [
      request('r-pending', {}),
      request('r-future', { status: 'approved', from: '2026-12-15', to: '2026-12-15' }),
      request('r-started', { status: 'approved', from: '2026-12-01', to: '2026-12-02', halfDays: 4 }),
      request('r-rejected', { status: 'rejected', from: '2026-12-20', to: '2026-12-20' }),
    ],
    ...over,
  }
}

const noClaims: ApiMyClaims = { staff: STAFF, today: TODAY, items: [] }

function claim(over: Partial<ApiClaim> = {}): ApiClaim {
  return {
    id: 'c-1',
    number: 'CLM-0037',
    staff: STAFF,
    type: 'travel',
    amountPaise: 64_050,
    expenseDate: '2026-12-01',
    description: 'Auto fare to the science fair',
    receipt: { fileName: 'bill.pdf', contentType: 'application/pdf', sizeBytes: 1000 },
    status: 'submitted',
    submittedAt: '2026-12-02T10:00:00Z',
    submittedOn: '2026-12-02',
    decidedOn: null,
    decidedBy: null,
    note: null,
    payout: null,
    payrollMonth: null,
    paidOn: null,
    paidReference: null,
    ...over,
  }
}

let server: ReturnType<typeof fakeServer>
let uploads: { url: string; method: string }[]

async function setup(role: 'teacher' | 'staff', mine: ApiMyLeave = myLeave()) {
  await AsyncStorage.clear()
  await clearTokens()
  usePrefs.setState({ language: 'en', school: AARAMBH, role, roles: [role] })
  await saveTokens(appTokens(1, role))
  uploads = []
  server = fakeServer()
  server.on('GET', '/v1/me', () => ({ status: 200, body: meBody(role) }))
  server.on('GET', '/v1/hr/leave/me', () => ({ status: 200, body: mine }))
  server.on('GET', '/v1/hr/claims/me', () => ({ status: 200, body: noClaims }))
  server.on('GET', '/v1/payroll/payslips/me', () => ({ status: 200, body: { staff: STAFF, items: [] } }))
  server.on('GET', '/v1/timetable/me', () => ({
    status: 200,
    body: {
      teacherId: 'st1',
      bells: [{ period: 1, startTime: '08:30', endTime: '09:15' }],
      sections: [{ id: 's1', className: '10', sectionName: 'A', room: null, classTeacherId: 'st1' }],
      subjects: [{ id: 'sub1', name: 'Mathematics', code: 'MAT', shortName: 'Maths' }],
      teachers: [],
      slots: [
        {
          id: 'sl1',
          sectionId: 's1',
          day: 1,
          period: 1,
          subjectId: 'sub1',
          teacherId: 'st1',
          room: 'R12',
          startTime: '08:30',
          endTime: '09:15',
        },
      ],
      coverSlots: [],
      substitutions: [],
    },
  }))
  const base = server.fetch
  // The picked file's uri and the signed upload link are not the API's host: answer them here.
  globalThis.fetch = (async (url: string, init: { method: string }) => {
    if (url.startsWith('file:')) return { status: 200, blob: async () => ({ size: 2048 }) }
    if (url.startsWith(UPLOAD_URL)) {
      uploads.push({ url, method: init.method })
      return { status: 200 }
    }
    return base(url, init as never)
  }) as unknown as typeof fetch
}

async function open(role: 'teacher' | 'staff', initialTab?: 'leave' | 'payslips' | 'claims' | 'timetable') {
  const client = newClient()
  // A finished mutation otherwise keeps a 5-minute garbage-collection timer, which stops Jest from exiting.
  client.setDefaultOptions({ ...client.getDefaultOptions(), mutations: { gcTime: Infinity } })
  await render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RoleProvider role={role}>
          <StaffMe initialTab={initialTab} />
        </RoleProvider>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return client
}

const idempotencyKey = (call: { headers: Record<string, string> }) =>
  Object.entries(call.headers).find(([k]) => k.toLowerCase() === 'idempotency-key')?.[1]

afterEach(() => jest.clearAllMocks())

describe('rules', () => {
  const my = myLeave()
  it('apply leave validates with leaveRequestProblem', () => {
    const base = { typeCode: 'CL', from: '2026-12-08', to: '2026-12-08', halfDay: false }
    expect(leaveApplyProblem(my, base)).toBeNull()
    // A Sunday is no working day; a range backwards is bad dates; a half day takes its first day only.
    expect(leaveApplyProblem(my, { ...base, from: '2026-12-13', to: '2026-12-13' })).toBe('no_working_days')
    expect(leaveApplyProblem(my, { ...base, from: '2026-12-09', to: '2026-12-08' })).toBe('bad_dates')
    expect(leaveApplyProblem(my, { ...base, from: '2026-11-01', to: '2026-11-01' })).toBe('too_early')
    expect(leaveApplyProblem(my, { ...base, from: '2027-03-30', to: '2027-04-02' })).toBe('spans_years')
    expect(leaveApplyProblem(my, { ...base, from: '2026-12-08', to: '2026-12-12', halfDay: true })).toBeNull()
    expect(draftDays(my, { ...base, to: '2026-12-12', halfDay: true })).toBe(0.5)
    // 7 days are requestable (16 available less 2 held, in half days); 8 working days is over.
    expect(leaveApplyProblem(my, { ...base, to: '2026-12-16' })).toEqual({ balance: 7 })
    // Leave without pay has no limit.
    expect(leaveApplyProblem(my, { ...base, typeCode: 'LOP', to: '2026-12-16' })).toBeNull()
  })

  it('cancel allowed only per cancelLeaveProblem', () => {
    const byId = (id: string) => my.requests.find((r) => r.id === id)!
    expect(canCancelLeave(my, byId('r-pending'))).toBe(true)
    expect(canCancelLeave(my, byId('r-future'))).toBe(true)
    expect(canCancelLeave(my, byId('r-started'))).toBe(false)
    expect(canCancelLeave(my, byId('r-rejected'))).toBe(false)
  })

  it('reads a claim file by its type or extension, and checks its size', () => {
    expect(claimFileType({ name: 'bill.PDF', mimeType: null })).toBe('application/pdf')
    expect(claimFileProblem({ name: 'notes.txt', mimeType: 'text/plain', size: 10 })).toBe('type')
    expect(claimFileProblem({ name: 'bill.pdf', mimeType: 'application/pdf', size: 11 * 1024 * 1024 })).toBe('size')
    expect(claimFileProblem({ name: 'bill.pdf', mimeType: 'application/pdf', size: 0 })).toBe('size')
    expect(claimFileProblem({ name: 'bill.jpg', mimeType: 'image/jpeg', size: 1000 })).toBeNull()
    expect(claimAmountPaise('640.5')).toEqual({ paise: 64_050 })
    expect(claimAmountPaise('0')).toEqual({ problem: 'amount' })
    expect(claimAmountPaise('99999999')).toEqual({ problem: 'too_big' })
    expect(claimAmountPaise('10.999')).toEqual({ problem: 'amount' })
    expect(claimAmountPaise('10.5')).toEqual({ paise: 1050 })
    expect(claimAmountPaise('10.05')).toEqual({ paise: 1005 })
    expect(claimAmountPaise('.')).toEqual({ problem: 'amount' })
  })
})

const last = <T,>(items: T[]) => items[items.length - 1] as T
const press = (name: string | RegExp, which: 'first' | 'last' = 'first') => {
  const all = screen.getAllByRole('button', { name })
  return fireEvent.press(which === 'first' ? all[0]! : last(all))
}

describe('Me: leave', () => {
  it('shows balances and offers cancel only where the rule allows', async () => {
    await setup('teacher')
    await open('teacher')
    expect(await screen.findByText('Casual leave (CL)')).toBeTruthy()
    expect(screen.getByText('8/12')).toBeTruthy()
    // The pending request and the approved one that has not started; not the started one or the rejected one.
    expect(screen.getAllByRole('button', { name: 'Cancel request' })).toHaveLength(2)
  })

  it('apply leave validates, then sends one request with a key', async () => {
    await setup('teacher')
    server.on('POST', '/v1/hr/leave/requests', (call) => ({
      status: 201,
      body: request('r-new', call.body as Partial<ApiStaffLeaveRequest>),
    }))
    await open('teacher')
    await screen.findByText('Casual leave (CL)')
    await press('Apply leave')
    await pickDate('From', '2026-12-13')
    expect(await screen.findByText('Those dates have no working days: the school is closed.')).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Family function')
    await press('Apply leave', 'last')
    expect(server.callsTo('POST', '/v1/hr/leave/requests')).toHaveLength(0)

    await pickDate('From', '2026-12-08')
    await pickDate('To', '2026-12-08')
    await press('Apply leave', 'last')
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/leave/requests')).toHaveLength(1))
    const call = server.callsTo('POST', '/v1/hr/leave/requests')[0]!
    expect(call.body).toEqual({ typeCode: 'CL', from: '2026-12-08', to: '2026-12-08', reason: 'Family function' })
    expect(idempotencyKey(call)).toBeTruthy()
  })

  it('a half day is one day and says so to the server', async () => {
    await setup('teacher')
    server.on('POST', '/v1/hr/leave/requests', () => ({ status: 201, body: request('r-new', {}) }))
    await open('teacher')
    await screen.findByText('Casual leave (CL)')
    await press('Apply leave')
    await fireEvent(screen.getByLabelText('Half day'), 'valueChange', true)
    expect(screen.queryByRole('button', { name: /^To:/ })).toBeNull()
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Doctor')
    await press('Apply leave', 'last')
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/leave/requests')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/hr/leave/requests')[0]!.body).toMatchObject({
      halfDay: true,
      from: '2026-12-08',
      to: '2026-12-08',
    })
  })

  it('cancels a pending request after a confirmation', async () => {
    await setup('teacher')
    server.on('POST', '/v1/hr/leave/requests/r-pending/cancel', () => ({
      status: 200,
      body: request('r-pending', { status: 'cancelled' }),
    }))
    await open('teacher')
    await screen.findByText('Casual leave (CL)')
    await press('Cancel request')
    expect(await screen.findByText('Cancel this leave request?')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/hr/leave/requests/r-pending/cancel')).toHaveLength(0)
    await press('Cancel request', 'last')
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/leave/requests/r-pending/cancel')).toHaveLength(1))
  })

  it('says plainly that a write needs the network', async () => {
    await setup('teacher')
    server.on('POST', '/v1/hr/leave/requests/r-pending/cancel', () => {
      throw new TypeError('Network request failed')
    })
    await open('teacher')
    await screen.findByText('Casual leave (CL)')
    await press('Cancel request')
    await press('Cancel request', 'last')
    expect(await screen.findByText(/You need to be online for this/)).toBeTruthy()
  })
})

describe('Me: payslips', () => {
  it('payslip totals match computePayslip', async () => {
    await setup('teacher')
    const computed = computePayslip({
      monthDays: 31,
      notEmployedHalfDays: 0,
      lopHalfDays: 0,
      basicPaise: 5_200_000,
      components: [],
      tdsMonthlyPaise: 200_000,
      claims: [{ id: 'c1', number: 'CLM-0031', amountPaise: 64_050 }],
      adjustments: [],
      loans: [],
      trueUps: [],
    })
    const slip: ApiPayslip = {
      id: 'p1',
      month: '2026-11',
      runStatus: 'published',
      staff: { ...STAFF, joiningDate: '2014-06-02' },
      monthDays: 31,
      paidHalfDays: computed.paidHalfDays,
      lopHalfDays: computed.lopHalfDays,
      lopDays: [],
      earnings: computed.lines.filter((l) => l.kind === 'earning'),
      deductions: computed.lines.filter((l) => l.kind === 'deduction'),
      grossPaise: computed.grossPaise,
      deductionsPaise: computed.deductionsPaise,
      netPaise: computed.netPaise,
      paidOn: '2026-11-30',
      bank: null,
    }
    const body: ApiMyPayslips = { staff: STAFF, items: [slip] }
    server.on('GET', '/v1/payroll/payslips/me', () => ({ status: 200, body }))
    await open('teacher', 'payslips')
    await fireEvent.press(await screen.findByText('November 2026'))
    expect((await screen.findByTestId('payslip-gross')).props.children).toBe(formatPay(computed.grossPaise / 100))
    expect(screen.getByTestId('payslip-deductions').props.children).toBe(formatPay(computed.deductionsPaise / 100))
    expect(screen.getByTestId('payslip-net').props.children).toBe(formatPay(computed.netPaise / 100))
    // The claim is a line, with its paise kept.
    expect(screen.getByText('₹640.50')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /print|download/i })).toBeNull()
  })
})

describe('Me: claims', () => {
  const pick = (assets: { uri: string; name: string; mimeType: string; size: number }[]) =>
    jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValueOnce({ canceled: false, assets } as never)

  it('claim receipt type and size checked before upload', async () => {
    await setup('teacher')
    server.on('POST', '/v1/hr/claims/receipt-uploads', () => ({
      status: 201,
      body: {
        uploadId: 'u1',
        method: 'PUT',
        url: UPLOAD_URL,
        headers: { 'Content-Type': 'application/pdf' },
        expiresAt: '2026-12-07T10:00:00Z',
      },
    }))
    server.on('POST', '/v1/hr/claims', (call) => ({
      status: 201,
      body: claim({ amountPaise: (call.body as { amountPaise: number }).amountPaise }),
    }))
    await open('teacher', 'claims')
    await screen.findByRole('button', { name: 'Submit reimbursement' })
    await press('Submit reimbursement')

    pick([{ uri: 'file:///cache/notes.txt', name: 'notes.txt', mimeType: 'text/plain', size: 10 }])
    await press('Choose a PDF')
    expect(await screen.findByText('Attach a PDF, JPEG or PNG.')).toBeTruthy()
    pick([{ uri: 'file:///cache/big.pdf', name: 'big.pdf', mimeType: 'application/pdf', size: 11 * 1024 * 1024 }])
    await press('Choose a PDF')
    expect(await screen.findByText('The receipt must be 10 MB or smaller, and not empty.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/hr/claims/receipt-uploads')).toHaveLength(0)
    expect(uploads).toHaveLength(0)

    pick([{ uri: 'file:///cache/bill.pdf', name: 'bill.pdf', mimeType: 'application/pdf', size: 2048 }])
    await press('Choose a PDF')
    expect(await screen.findByText('bill.pdf')).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText('Amount (₹)'), '640.50')
    await fireEvent.changeText(screen.getByLabelText('What was it for?'), 'Auto fare to the science fair')
    await press('Submit reimbursement', 'last')
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/claims')).toHaveLength(1))
    expect(uploads).toEqual([{ url: UPLOAD_URL, method: 'PUT' }])
    const call = server.callsTo('POST', '/v1/hr/claims')[0]!
    expect(call.body).toMatchObject({
      type: 'travel',
      amountPaise: 64_050,
      description: 'Auto fare to the science fair',
      receipt: { uploadId: 'u1', fileName: 'bill.pdf', contentType: 'application/pdf', sizeBytes: 2048 },
    })
    expect(idempotencyKey(call)).toBeTruthy()
  })

  it('a refused claim drops the cached upload: the retry gets a fresh ticket and key', async () => {
    await setup('teacher')
    let tickets = 0
    server.on('POST', '/v1/hr/claims/receipt-uploads', () => ({
      status: 201,
      body: {
        uploadId: `u${++tickets}`,
        method: 'PUT',
        url: UPLOAD_URL,
        headers: {},
        expiresAt: '2026-12-07T10:00:00Z',
      },
    }))
    server.on('POST', '/v1/hr/claims', () => ({
      status: 422,
      body: { error: { code: 'validation_failed', message: 'no' } },
    }))
    await open('teacher', 'claims')
    await screen.findByRole('button', { name: 'Submit reimbursement' })
    await press('Submit reimbursement')
    pick([{ uri: 'file:///cache/bill.pdf', name: 'bill.pdf', mimeType: 'application/pdf', size: 2048 }])
    await press('Choose a PDF')
    await screen.findByText('bill.pdf')
    await fireEvent.changeText(screen.getByLabelText('Amount (₹)'), '10.05')
    await fireEvent.changeText(screen.getByLabelText('What was it for?'), 'Fare')
    await press('Submit reimbursement', 'last')
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/claims')).toHaveLength(1))
    // The failure is shown, the form is edited (a new attempt), and the second send starts from a fresh upload.
    await screen.findByText(/That did not go through|did not go through/)
    await press('Submit reimbursement', 'last')
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/claims')).toHaveLength(2))
    expect(server.callsTo('POST', '/v1/hr/claims/receipt-uploads')).toHaveLength(2)
    const [first, second] = server.callsTo('POST', '/v1/hr/claims')
    expect(idempotencyKey(first!)).not.toBe(idempotencyKey(second!))
    expect((second!.body as { receipt: { uploadId: string } }).receipt.uploadId).toBe('u2')
  })

  it('lists claims and opens a receipt through its signed link', async () => {
    await setup('teacher')
    server.on('GET', '/v1/hr/claims/me', () => ({ status: 200, body: { ...noClaims, items: [claim()] } }))
    server.on('GET', '/v1/hr/claims/c-1/receipt', () => ({
      status: 200,
      body: { url: 'https://files.example.test/bill.pdf?sig=1', expiresAt: '2026-12-07T10:05:00Z' },
    }))
    const open_ = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    await open('teacher', 'claims')
    expect(await screen.findByText('CLM-0037 · Travel')).toBeTruthy()
    expect(screen.getByText('₹640.50')).toBeTruthy()
    await press('Open receipt bill.pdf')
    await waitFor(() => expect(open_).toHaveBeenCalledWith('https://files.example.test/bill.pdf?sig=1'))
  })
})

describe('Me: tabs and account', () => {
  it('non-teaching has no timetable tab', async () => {
    await setup('staff')
    await open('staff')
    await screen.findByText('Casual leave (CL)')
    expect(screen.getByRole('tab', { name: 'Leave' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Claims' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Timetable' })).toBeNull()
    expect(server.callsTo('GET', '/v1/timetable/me')).toHaveLength(0)
  })

  it('a teacher sees this week, and the language switch and Sign out stay reachable', async () => {
    await setup('teacher')
    await open('teacher')
    await fireEvent.press(await screen.findByRole('tab', { name: 'Timetable' }))
    expect(await screen.findByText('Period 1 · 10-A · Maths')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(screen.getByLabelText('Language')).toBeTruthy()
  })

  it('opens the tab a link names, and says so when there is no staff record', async () => {
    await setup('staff')
    server.on('GET', '/v1/hr/claims/me', () => ({ status: 403, body: { error: { code: 'forbidden', message: 'no' } } }))
    await open('staff', 'claims')
    expect(await screen.findByText('No staff record yet')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
  })
})
