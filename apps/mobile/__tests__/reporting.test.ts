// Crash and performance reporting (Phase 3, lane 3c): Firebase Crashlytics and Performance, with nothing personal in
// any report. The RNFB modules are replaced by recorders so each test can read exactly what would have been sent.
import { fireEvent, render, screen } from '@testing-library/react-native'
import type { ConfigContext, ExpoConfig } from 'expo/config'
import { createElement } from 'react'
import { ApiError } from '@shared/api/client'
import type { OutboxFlushResult, OutboxItem } from '@shared/outbox'

const mockApps: { name: string }[] = [{ name: '[DEFAULT]' }]
jest.mock('@react-native-firebase/app', () => ({
  getApps: jest.fn(() => mockApps),
  getApp: jest.fn(() => mockApps[0]),
}))

const mockCrashlytics = { name: 'crashlytics' }
jest.mock('@react-native-firebase/crashlytics', () => ({
  getCrashlytics: jest.fn(() => mockCrashlytics),
  setCrashlyticsCollectionEnabled: jest.fn(async () => null),
  recordError: jest.fn(),
  log: jest.fn(),
  setAttributes: jest.fn(async () => null),
  setAttribute: jest.fn(async () => null),
  setUserId: jest.fn(async () => null),
  crash: jest.fn(),
}))

const mockMetric = { setHttpResponseCode: jest.fn(), start: jest.fn(), stop: jest.fn() }
const mockTrace = { start: jest.fn(), stop: jest.fn(), putAttribute: jest.fn() }
const mockPerf: { dataCollectionEnabled?: boolean } = {}
jest.mock('@react-native-firebase/perf', () => ({
  getPerformance: jest.fn(() => mockPerf),
  httpMetric: jest.fn(() => mockMetric),
  trace: jest.fn(() => mockTrace),
}))

/* eslint-disable @typescript-eslint/no-require-imports */
const crashlytics = require('@react-native-firebase/crashlytics') as Record<string, jest.Mock>
const perf = require('@react-native-firebase/perf') as Record<string, jest.Mock>
/* eslint-enable @typescript-eslint/no-require-imports */

import {
  abandonFirstScreen,
  clearReportingContext,
  initReporting,
  isUnexpectedError,
  markFirstScreen,
  noteRoute,
  reportError,
  reportingAllowed,
  reportingEnabled,
  reportOutboxFailures,
  resetReportingForTests,
  routePattern,
  scrubMessage,
  setReportingContext,
  traceFetch,
  triggerTestCrash,
  watchReportingContext,
} from '../src/reporting'
import { VersionRow } from '../src/components/VersionRow'
import { queryClient } from '../src/api/queryClient'
import { usePrefs } from '../src/store/prefs'

/** The one error the last recordError call sent. */
function lastRecorded(): Error {
  const calls = crashlytics.recordError!.mock.calls
  expect(calls.length).toBeGreaterThan(0)
  return calls[calls.length - 1]![1] as Error
}

beforeEach(() => {
  jest.clearAllMocks()
  mockApps.splice(0, mockApps.length, { name: '[DEFAULT]' })
  delete mockPerf.dataCollectionEnabled
  resetReportingForTests()
})

describe('when reporting is on', () => {
  it('is off in a dev build, in Jest, and with no Firebase app', () => {
    expect(reportingAllowed({ dev: true, jest: false })).toBe(false)
    expect(reportingAllowed({ dev: false, jest: true })).toBe(false)
    mockApps.splice(0)
    expect(reportingAllowed({ dev: false, jest: false })).toBe(false)
    mockApps.push({ name: '[DEFAULT]' })
    expect(reportingAllowed({ dev: false, jest: false })).toBe(true)
    // Detected, not passed in: this is Jest.
    expect(reportingAllowed()).toBe(false)
  })

  it('a build with no Firebase app (no google-services.json) never touches Crashlytics or Perf', () => {
    mockApps.splice(0)
    initReporting({ variant: 'staging', enabled: true })
    expect(reportingEnabled()).toBe(false)
    expect(crashlytics.getCrashlytics).not.toHaveBeenCalled()
    expect(perf.getPerformance).not.toHaveBeenCalled()
    reportError(new Error('boom'), 'test')
    expect(crashlytics.recordError).not.toHaveBeenCalled()
  })

  it('switches collection off when not enabled, and sends nothing', () => {
    initReporting({ variant: 'staging', enabled: false })
    expect(crashlytics.setCrashlyticsCollectionEnabled).toHaveBeenCalledWith(mockCrashlytics, false)
    expect(mockPerf.dataCollectionEnabled).toBe(false)
    expect(reportingEnabled()).toBe(false)
    reportError(new Error('boom'), 'test')
    setReportingContext({ role: 'parent', school: 'aarambh', locale: 'en' })
    expect(crashlytics.recordError).not.toHaveBeenCalled()
    expect(crashlytics.setAttributes).not.toHaveBeenCalled()
  })

  it('switches collection on when enabled, with only the variant and app version as keys, and never a user id', () => {
    initReporting({ variant: 'production', enabled: true, appVersion: '0.1.0 (2)' })
    expect(crashlytics.setCrashlyticsCollectionEnabled).toHaveBeenCalledWith(mockCrashlytics, true)
    expect(mockPerf.dataCollectionEnabled).toBe(true)
    expect(crashlytics.setAttributes).toHaveBeenCalledWith(mockCrashlytics, {
      variant: 'production',
      appVersion: '0.1.0 (2)',
    })
    expect(crashlytics.setUserId).not.toHaveBeenCalled()
  })
})

describe('scrubbing (Review Focus 4)', () => {
  beforeEach(() => initReporting({ variant: 'staging', enabled: true }))

  it('a phone number and a query string never leave the phone', () => {
    reportError(new Error('Parent 9876543210 not found ?token=abc'), 'test')
    const sent = lastRecorded()
    expect(sent.message).toBe('Parent [n] not found')
    expect(sent.name).toBe('Error')
    expect(sent.stack ?? '').not.toContain('9876543210')
    expect(sent.stack ?? '').not.toContain('token')
  })

  it('removes emails, UUIDs and long digit runs, and keeps short numbers', () => {
    expect(scrubMessage('mail ravi.k@school.in about 3f2a1c4e-8b9d-4e2f-a1b2-c3d4e5f6a7b8 roll 12 id 1234567')).toBe(
      'mail [email] about [id] roll 12 id [n]',
    )
    expect(scrubMessage('https://api.zocampus.in/api/v1/x?phone=98')).toBe('https://api.zocampus.in/api/v1/x')
  })

  it('an API error sends its code and status, never the server body or message', () => {
    const error = new ApiError({
      code: 'validation_failed',
      status: 422,
      message: 'Student Rahul Sharma (9876543210) is not in 10-A',
      details: { name: 'Rahul Sharma', phone: '9876543210' },
    })
    reportError(error, 'query')
    const sent = lastRecorded()
    expect(sent.name).toBe('ApiError')
    expect(sent.message).toBe('validation_failed 422')
    expect(JSON.stringify(sent)).not.toContain('Rahul')
    expect(sent.stack ?? '').not.toContain('Rahul')
  })

  it('a thrown non-Error is reported by its type only', () => {
    reportError({ phone: '9876543210', name: 'Kavita' }, 'test')
    const sent = lastRecorded()
    expect(sent.message).toBe('Non-error thrown: object')
  })

  it('an unhandled JS error reaches Crashlytics scrubbed (the global handler is wrapped)', () => {
    resetReportingForTests()
    const received: Error[] = []
    let handler: (error: unknown, fatal?: boolean) => void = (e) => received.push(e as Error)
    const errorUtils = {
      getGlobalHandler: () => handler,
      setGlobalHandler: (next: typeof handler) => {
        handler = next
      },
    }
    ;(globalThis as unknown as { ErrorUtils: typeof errorUtils }).ErrorUtils = errorUtils
    try {
      initReporting({ variant: 'staging', enabled: true })
      handler(new TypeError('Cannot read name of Kavita 9876543210'), true)
      expect(received).toHaveLength(1)
      expect(received[0]!.message).toBe('Cannot read name of Kavita [n]')
      expect(received[0]!.name).toBe('TypeError')
    } finally {
      delete (globalThis as unknown as { ErrorUtils?: unknown }).ErrorUtils
    }
  })

  it('a thrown string or object never reaches Crashlytics raw (review I-2)', () => {
    resetReportingForTests()
    const received: unknown[] = []
    let handler: (error: unknown, fatal?: boolean) => void = (e) => received.push(e)
    const errorUtils = {
      getGlobalHandler: () => handler,
      setGlobalHandler: (next: typeof handler) => {
        handler = next
      },
    }
    ;(globalThis as unknown as { ErrorUtils: typeof errorUtils }).ErrorUtils = errorUtils
    try {
      initReporting({ variant: 'staging', enabled: true })
      handler('call 9876543210', true)
      handler({ phone: '9876543210', name: 'Kavita' }, false)
      expect(received).toHaveLength(2)
      for (const sent of received) {
        expect(sent).toBeInstanceOf(Error)
        expect(JSON.stringify({ m: (sent as Error).message, s: (sent as Error).stack })).not.toMatch(/\d{6}/)
        expect((sent as Error).message).not.toContain('Kavita')
      }
      expect((received[0] as Error).message).toBe('Non-error thrown: string')
    } finally {
      delete (globalThis as unknown as { ErrorUtils?: unknown }).ErrorUtils
    }
  })

  it('a multi-line message never survives in the stack, even a line that looks like a frame (review M1)', () => {
    const error = new Error('ravi.k@school.in already invited\nparent 98765 43210 too')
    error.stack = [
      'Error: ravi.k@school.in already invited',
      'ravi.k@school.in already invited',
      'parent 98765 43210 too',
      '    at inviteGuardian (index.android.bundle?platform=android:1:2345)',
      '    at ravi.k@school.in (index.android.bundle:1:99)',
    ].join('\n')
    reportError(error, 'test')
    const sent = lastRecorded()
    expect(sent.stack).not.toContain('school.in')
    expect(sent.stack).not.toContain('43210')
    expect(sent.stack).not.toContain('platform')
    expect(sent.stack).toContain('at inviteGuardian (index.android.bundle:1:2345)')
    expect(sent.message).toBe('[email] already invited\nparent [n] too')
  })

  it('a message line that starts with "at " keeps nothing personal in its brackets', () => {
    const error = new Error('x')
    error.stack = [
      'Error: x',
      'at least one guardian (ravi@x.in 9876543210)',
      '    at f (address at index.android.bundle:1:20)',
      '    at g (native)',
    ].join('\n')
    reportError(error, 'test')
    const stack = lastRecorded().stack ?? ''
    expect(stack).not.toContain('ravi@x.in')
    expect(stack).not.toContain('9876543210')
    expect(stack).toContain('at f (address at index.android.bundle:1:20)')
    expect(stack).toContain('at g (native)')
  })

  it('phone numbers written with separators are scrubbed (review M2)', () => {
    expect(scrubMessage('call +91 98765 43210 now')).toBe('call [n] now')
    expect(scrubMessage('call 98765-43210 now')).toBe('call [n] now')
    expect(scrubMessage('office (080) 2345 6789')).toBe('office [n]')
    expect(scrubMessage('ring 080.2345.6789')).toBe('ring [n]')
    // Short numbers stay: rolls, classes, counts.
    expect(scrubMessage('roll 12 of 10-A, 3 of 40')).toBe('roll 12 of 10-A, 3 of 40')
  })
})

describe('context keys', () => {
  beforeEach(() => initReporting({ variant: 'staging', enabled: true }))

  it('setReportingContext sends exactly role, school and locale: never a name or phone number', () => {
    jest.clearAllMocks()
    setReportingContext({
      role: 'parent',
      school: 'aarambh',
      locale: 'hi',
      name: 'Suresh Sharma',
      phone: '9876543210',
    } as never)
    expect(crashlytics.setAttributes).toHaveBeenCalledTimes(1)
    expect(crashlytics.setAttributes).toHaveBeenCalledWith(mockCrashlytics, {
      role: 'parent',
      school: 'aarambh',
      locale: 'hi',
    })
    expect(crashlytics.setUserId).not.toHaveBeenCalled()
  })

  it('a role or school that is not one of the known shapes is sent empty', () => {
    jest.clearAllMocks()
    setReportingContext({ role: 'Suresh' as never, school: 'Suresh Sharma 98765', locale: 'en' })
    expect(crashlytics.setAttributes).toHaveBeenCalledWith(mockCrashlytics, { role: '', school: '', locale: 'en' })
  })

  it('clearReportingContext empties role and school', () => {
    jest.clearAllMocks()
    clearReportingContext()
    expect(crashlytics.setAttributes).toHaveBeenCalledWith(mockCrashlytics, { role: '', school: '' })
  })

  it('follows the session: set after sign-in, cleared on sign-out', () => {
    usePrefs.getState().clearSession()
    usePrefs.getState().setSchool({ subdomain: 'aarambh', name: 'Aarambh Public School' } as never)
    usePrefs.getState().setLanguage('kn')
    const stop = watchReportingContext(usePrefs)
    try {
      jest.clearAllMocks()
      usePrefs.getState().setSession('teacher', ['teacher'])
      expect(crashlytics.setAttributes).toHaveBeenLastCalledWith(mockCrashlytics, {
        role: 'teacher',
        school: 'aarambh',
        locale: 'kn',
      })
      jest.clearAllMocks()
      usePrefs.getState().clearSession() // what every sign-out path ends with (appApi.endSession)
      expect(crashlytics.setAttributes).toHaveBeenLastCalledWith(mockCrashlytics, { role: '', school: '' })
      // Telugu is a locale the app has, so it is reported as it is.
      usePrefs.getState().setLanguage('te')
      jest.clearAllMocks()
      usePrefs.getState().setSession('teacher', ['teacher'])
      expect(crashlytics.setAttributes).toHaveBeenLastCalledWith(mockCrashlytics, {
        role: 'teacher',
        school: 'aarambh',
        locale: 'te',
      })
    } finally {
      stop()
      usePrefs.getState().setLanguage('en')
      usePrefs.getState().setSchool(null)
    }
  })
})

describe('network traces', () => {
  it('routePattern keeps only the route', () => {
    expect(routePattern('/v1/students/3f2a1c4e-8b9d-4e2f-a1b2-c3d4e5f6a7b8/marks?term=1')).toBe(
      '/v1/students/:id/marks',
    )
    expect(routePattern('/api/v1/fees/accounts/12345#top')).toBe('/api/v1/fees/accounts/:id')
    expect(routePattern('/v1/me')).toBe('/v1/me')
  })

  it('traces a call by its route pattern and status, only while reporting is on', async () => {
    const inner = jest.fn(async () => ({ status: 200, ok: true }) as never)
    const traced = traceFetch(inner)

    await traced('https://api.staging.zocampus.in/api/v1/students/3f2a1c4e-8b9d-4e2f-a1b2-c3d4e5f6a7b8?x=1', {
      method: 'GET',
    } as never)
    expect(perf.httpMetric).not.toHaveBeenCalled()

    initReporting({ variant: 'staging', enabled: true })
    await traced('https://api.staging.zocampus.in/api/v1/students/3f2a1c4e-8b9d-4e2f-a1b2-c3d4e5f6a7b8?x=1', {
      method: 'post',
    } as never)
    expect(perf.httpMetric).toHaveBeenCalledWith(
      mockPerf,
      'https://api.staging.zocampus.in/api/v1/students/:id',
      'POST',
    )
    expect(mockMetric.start).toHaveBeenCalled()
    expect(mockMetric.setHttpResponseCode).toHaveBeenCalledWith(200)
    expect(mockMetric.stop).toHaveBeenCalled()
    expect(inner).toHaveBeenCalledTimes(2)
  })

  it('a failed call still stops its trace and rethrows', async () => {
    initReporting({ variant: 'staging', enabled: true })
    const traced = traceFetch(async () => {
      throw new TypeError('Network request failed')
    })
    await expect(traced('https://api.staging.zocampus.in/api/v1/me', undefined as never)).rejects.toThrow(
      'Network request failed',
    )
    expect(mockMetric.stop).toHaveBeenCalled()
  })
})

describe('first_screen trace', () => {
  it('runs from launch until the first tab has data, once', () => {
    initReporting({ variant: 'staging', enabled: true })
    expect(perf.trace).toHaveBeenCalledWith(mockPerf, 'first_screen')
    expect(mockTrace.start).toHaveBeenCalledTimes(1)
    markFirstScreen()
    markFirstScreen()
    expect(mockTrace.stop).toHaveBeenCalledTimes(1)
  })

  it('a launch that opens on a notification or link screen first is not measured (review M7)', () => {
    initReporting({ variant: 'staging', enabled: true })
    noteRoute('/')
    noteRoute('/inbox/circulars/3f2a1c4e')
    markFirstScreen()
    expect(mockTrace.stop).not.toHaveBeenCalled()
  })

  it('the first tab at / is measured, and later navigation changes nothing', () => {
    initReporting({ variant: 'staging', enabled: true })
    noteRoute('/')
    markFirstScreen()
    noteRoute('/fees')
    expect(mockTrace.stop).toHaveBeenCalledTimes(1)
  })

  it('a launch that goes to sign-in first is not measured', () => {
    initReporting({ variant: 'staging', enabled: true })
    abandonFirstScreen()
    markFirstScreen()
    expect(mockTrace.stop).not.toHaveBeenCalled()
  })
})

describe('where errors come from', () => {
  beforeEach(() => initReporting({ variant: 'staging', enabled: true }))

  it('only unexpected errors count: not 4xx refusals, not offline', () => {
    expect(isUnexpectedError(new ApiError({ code: 'not_found', status: 404, message: 'x' }))).toBe(false)
    expect(isUnexpectedError(new ApiError({ code: 'network_error', status: 0, message: 'x' }))).toBe(false)
    expect(isUnexpectedError(new ApiError({ code: 'timeout', status: 0, message: 'x' }))).toBe(false)
    expect(isUnexpectedError(new ApiError({ code: 'internal_error', status: 500, message: 'x' }))).toBe(true)
    expect(isUnexpectedError(new TypeError('x'))).toBe(true)
    // A 2xx that wasn't the JSON expected (a misrouted path) is a bug worth seeing (review M3).
    expect(isUnexpectedError(new ApiError({ code: 'http_error', status: 200, message: 'x' }))).toBe(true)
    expect(isUnexpectedError(new ApiError({ code: 'http_error', status: 302, message: 'x' }))).toBe(true)
  })

  it("TanStack Query's global onError reports unexpected errors only", () => {
    const onError = queryClient.getQueryCache().config.onError!
    onError(new ApiError({ code: 'forbidden', status: 403, message: 'Rahul' }), {} as never)
    expect(crashlytics.recordError).not.toHaveBeenCalled()
    onError(new TypeError('bad parse'), {} as never)
    expect(lastRecorded().message).toBe('bad parse')
    jest.clearAllMocks()
    const onMutationError = queryClient.getMutationCache().config.onError!
    onMutationError(
      new ApiError({ code: 'internal_error', status: 500, message: 'Rahul' }),
      undefined,
      undefined,
      {} as never,
      {} as never,
    )
    expect(lastRecorded().message).toBe('internal_error 500')
  })

  it("the outbox's permanent failures are reported by code and status", () => {
    const item = { id: 'k1', kind: 'register', label: 'Rahul Sharma' } as OutboxItem
    const result: OutboxFlushResult = {
      sent: [],
      failed: ['k1', 'k2'],
      kept: [],
      outcomes: [
        {
          kind: 'refused',
          item,
          error: new ApiError({ code: 'validation_failed', status: 422, message: 'Rahul Sharma 9876543210' }),
        },
        { kind: 'expired', item: { ...item, id: 'k2', kind: 'checkIn' } },
        { kind: 'sent', item, result: null },
      ],
    }
    reportOutboxFailures(result)
    expect(crashlytics.recordError).toHaveBeenCalledTimes(2)
    const [refused, expired] = crashlytics.recordError!.mock.calls.map((c) => c[1] as Error)
    expect(refused!.message).toBe('validation_failed 422')
    expect(expired!.name).toBe('OutboxExpired')
    expect(JSON.stringify(crashlytics.log!.mock.calls)).not.toContain('Rahul')
  })
})

describe('test crash trigger (staging only)', () => {
  it('triggerTestCrash itself refuses outside staging (review M4)', () => {
    initReporting({ variant: 'production', enabled: true })
    expect(triggerTestCrash()).toBe(false)
    expect(crashlytics.crash).not.toHaveBeenCalled()
  })

  it('production never renders it', async () => {
    await render(createElement(VersionRow, { variant: 'production' }))
    expect(screen.queryByTestId('version-test-crash')).toBeNull()
    expect(screen.getByText(/Version/)).toBeTruthy()
  })

  it('staging crashes on the fifth long-press, only with reporting on', async () => {
    initReporting({ variant: 'staging', enabled: true })
    await render(createElement(VersionRow, { variant: 'staging' }))
    const row = screen.getByTestId('version-test-crash')
    for (let i = 0; i < 4; i++) await fireEvent(row, 'onLongPress')
    expect(crashlytics.crash).not.toHaveBeenCalled()
    await fireEvent(row, 'onLongPress')
    expect(crashlytics.crash).toHaveBeenCalledWith(mockCrashlytics)
  })
})

describe('app.config', () => {
  const STAGING_JSON = '__tests__/fixtures/firebase-android.staging.json'

  function evaluate(googleServices: string | undefined, variant?: string): ExpoConfig {
    const previous = process.env.GOOGLE_SERVICES_JSON
    const previousVariant = process.env.APP_VARIANT
    if (googleServices === undefined) delete process.env.GOOGLE_SERVICES_JSON
    else process.env.GOOGLE_SERVICES_JSON = googleServices
    if (variant === undefined) delete process.env.APP_VARIANT
    else process.env.APP_VARIANT = variant
    try {
      let result: ExpoConfig | undefined
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const factory = require('../app.config').default as (ctx: ConfigContext) => ExpoConfig
        result = factory({ config: {} as ExpoConfig } as ConfigContext)
      })
      return result!
    } finally {
      if (previous === undefined) delete process.env.GOOGLE_SERVICES_JSON
      else process.env.GOOGLE_SERVICES_JSON = previous
      if (previousVariant === undefined) delete process.env.APP_VARIANT
      else process.env.APP_VARIANT = previousVariant
    }
  }
  const names = (cfg: ExpoConfig) => (cfg.plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p))

  it('adds the Firebase plugins only when GOOGLE_SERVICES_JSON is set', () => {
    const without = names(evaluate(undefined))
    expect(without).not.toContain('@react-native-firebase/app')
    expect(without).not.toContain('@react-native-firebase/crashlytics')
    expect(without).not.toContain('@react-native-firebase/perf')
    const withJson = names(evaluate(STAGING_JSON))
    expect(withJson).toEqual(
      expect.arrayContaining([
        '@react-native-firebase/app',
        '@react-native-firebase/crashlytics',
        '@react-native-firebase/perf',
      ]),
    )
    // One expo-build-properties entry either way.
    expect(withJson.filter((n) => n === 'expo-build-properties')).toHaveLength(1)
  })

  it("refuses a google-services.json from the other variant's Firebase project (review M9)", () => {
    expect(() => evaluate(STAGING_JSON, 'production')).toThrow(
      /has no Android app in\.zocampus\.app \(it lists: in\.zocampus\.app\.staging\)\. A production build needs the production Firebase project/,
    )
  })

  it('refuses a GOOGLE_SERVICES_JSON that cannot be read', () => {
    expect(() => evaluate('__tests__/fixtures/missing.json')).toThrow(/could not be read as JSON/)
  })
})
