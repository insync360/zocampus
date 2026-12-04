// Defaulters, reminders, fee reports and exports (Prompt 20; PRD FEE-9). The contract is shared/fee-reports.ts; queries
// src/fees/readings.ts, defaulters.ts, reports.ts, reminders.ts and exports.ts.
//
//   GET  /fees/summary                        finance.view, whole school            the dashboards' fee tiles and daily
//                                                                                   series (dues: fee_dues field rule)
//   GET  /fees/defaulters?…                   finance.view + fee_dues, whole school accounts with something overdue,
//                                                                                   paged, with the list's totals
//   POST /fees/reminders/estimate             finance.remind + fee_dues     who would be reminded, and the cost
//   POST /fees/reminders                      finance.remind + fee_dues     201: reminders through the gateway
//   GET  /fees/reminders/channels             finance.remind + fee_dues     can WhatsApp carry a reminder now
//                                                                                   ({ channel: 'app' | 'whatsapp' }:
//                                                                                   src/fees/reminder-channel.ts)
//   GET  /fees/reports/collections?from=&to=  finance.view, whole school            by day, mode, class and head
//   GET  /fees/reports/outstanding            finance.view + fee_dues               dues by section, aged
//   GET  /fees/reports/concessions?from=&to=  finance.view, whole school
//   GET  /fees/reports/cancelled-receipts?…   finance.view, whole school
//   GET  /fees/reports/cheques?from=&to=      finance.view, whole school
//   GET  /fees/reports/refunds?from=&to=      finance.view, whole school
//   POST /fees/exports                        finance.export, whole school          a CSV file or Tally XML; audited
//                                                                                   (dues exports: fee_dues too)
//
// Every figure is worked out from the ledger when it is asked for (nothing here is stored), and the day is always the
// server's IST date. Parents and teachers reach none of these: each is whole-school only. A family reads its own
// account through GET /fees/accounts/:studentId (routes/fees.ts), which carries no office notes.
//
// Reminders: one transaction (idempotent, audited) writes who was reminded; the messages go through the message
// gateway afterwards (the fee-reminder-send job, or this request after its commit when the queue isn't running).
// Exports: the audit entry is written first; the file is then streamed a page at a time.
import { Hono, type Context } from 'hono'
import { canSeeField, type Principal } from '@shared/permissions'
import { rupeesOfPaise } from '@shared/fee-ledger'
import {
  RANGED_EXPORTS,
  REPORT_LIMITS,
  daysBetween,
  type ApiFeeSummary,
  type ApiReminderChannels,
  type ReminderSendChannel,
  type ReportRange,
  type WhatsAppReminderState,
} from '@shared/fee-reports'
import { addDays } from '@shared/fee-adjustments'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { listDefaulters, outstandingReport } from '../fees/defaulters'
import { planExport, type Transaction } from '../fees/exports'
import {
  abandonPaidReminders,
  dispatchReminders,
  estimateReminders,
  sendReminders,
  schoolPaidChannels,
  type ReminderDeps,
} from '../fees/reminders'
import { reminderChannelPlan, whatsappReminderState } from '../fees/reminder-channel'
import {
  cancelledReport,
  chequeReport,
  collectionReport,
  concessionReport,
  feeSummary,
  refundReport,
} from '../fees/reports'
import { feeActor, feeYear, type FeeYear } from '../fees/setup'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { hideFields, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { defaultersQuery, exportBody, rangeQuery, reminderBody } from './fees-reports-schemas'
import { readSchool } from './students'

const SCHOOL_ONLY = { scope: 'school-only' } as const

async function yearOrThrow(scope: SchoolScope): Promise<FeeYear> {
  const year = await feeYear(scope)
  if (!year) throw new AppError('not_found', 'Set up the current year first.')
  return year
}

/** Dues are for roles with the fee_dues field rule (the office, the accountant and the principal by default). */
function needDues(principal: Principal): void {
  if (!canSeeField(principal, 'fee_dues')) throw new AppError('forbidden', 'Your role can’t see fee dues.')
}

/**
 * The range a report covers: the dates asked for, or this academic year to date; never longer than
 * REPORT_LIMITS.maxDays (the default is cut to the latest days, a longer request is refused).
 */
function rangeOf(input: { from?: string; to?: string }, year: FeeYear, today: string): ReportRange {
  const to = input.to ?? today
  const earliest = addDays(to, -(REPORT_LIMITS.maxDays - 1))
  const from = input.from ?? (year.startsOn > earliest ? year.startsOn : earliest)
  if (from > to) throw new AppError('bad_request', 'The period ends before it starts.')
  if (daysBetween(from, to) >= REPORT_LIMITS.maxDays) {
    throw new AppError('bad_request', `A report covers at most ${REPORT_LIMITS.maxDays} days. Choose a shorter period.`)
  }
  return { from, to }
}

const SUMMARY_FIELDS = {
  outstandingPaise: 'fee_dues',
  outstandingStudents: 'fee_dues',
  duePaise: 'fee_dues',
  dueStudents: 'fee_dues',
  collectionRate: 'fee_dues',
} as const

const DEFAULTER_FIELDS = { guardianPhone: 'guardian_phones' } as const

function reminderDeps(c: Context<AppEnv>): ReminderDeps {
  const { db, clock, log, messaging, config } = c.var.deps
  return { db, clock, log, gateway: messaging.gateway, config, recipientKey: messaging.recipientKey }
}

/** Whether WhatsApp can carry a reminder now: a wired provider, and the school has it on. */
async function whatsappStateOf(c: Context<AppEnv>): Promise<WhatsAppReminderState> {
  const wired = c.var.deps.messaging.gateway.wired('whatsapp')
  // No provider: the answer doesn't depend on the school, so nothing is read.
  if (!wired) return whatsappReminderState(false, [])
  return readSchool(c, async (scope) => whatsappReminderState(true, await schoolPaidChannels(scope)))
}

/** What a reminder request may send; a channel that can't be used is refused before anything is read or written. */
async function channelPlanOf(c: Context<AppEnv>, input: { paid?: boolean; channel?: ReminderSendChannel }) {
  // Only a WhatsApp request needs to know whether WhatsApp is available.
  const state = input.channel === 'whatsapp' ? await whatsappStateOf(c) : 'not_connected'
  return reminderChannelPlan(input, state)
}

export function feeReportRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/fees/summary', permission('finance.view', SCHOOL_ONLY), async (c) => {
    const today = c.var.deps.clock.todayIST()
    const summary: ApiFeeSummary = await readSchool(c, async (scope) =>
      feeSummary(scope, await yearOrThrow(scope), today),
    )
    return c.json(hideFields(await principalOf(c), summary, SUMMARY_FIELDS))
  })

  r.get('/fees/defaulters', permission('finance.view', SCHOOL_ONLY), validate('query', defaultersQuery), async (c) => {
    const query = c.req.valid('query')
    const principal = await principalOf(c)
    needDues(principal)
    const today = c.var.deps.clock.todayIST()
    const page = await readSchool(c, async (scope) => listDefaulters(scope, await yearOrThrow(scope), today, query))
    return c.json(hideFields(principal, page, DEFAULTER_FIELDS))
  })

  r.get('/fees/reminders/channels', permission('finance.remind', SCHOOL_ONLY), async (c) => {
    needDues(await principalOf(c))
    const channels: ApiReminderChannels = { app: 'available', whatsapp: await whatsappStateOf(c) }
    return c.json(channels)
  })

  r.post(
    '/fees/reminders/estimate',
    permission('finance.remind', SCHOOL_ONLY),
    validate('json', reminderBody),
    async (c) => {
      const input = c.req.valid('json')
      needDues(await principalOf(c))
      const plan = await channelPlanOf(c, input)
      const today = c.var.deps.clock.todayIST()
      const { paidUsable: _internal, ...estimate } = await estimateReminders(
        reminderDeps(c),
        signedIn(c).schoolId,
        today,
        { studentIds: input.studentIds, ...plan },
      )
      return c.json(estimate)
    },
  )

  r.post(
    '/fees/reminders',
    permission('finance.remind', SCHOOL_ONLY),
    idempotent(),
    validate('json', reminderBody),
    async (c) => {
      const input = c.req.valid('json')
      needDues(await principalOf(c))
      const ctx = auditContextOf(c)
      const { clock, jobs } = c.var.deps
      const schoolId = signedIn(c).schoolId
      const today = clock.todayIST()
      const plan = await channelPlanOf(c, input)
      const { paid, whatsappOnly } = plan
      const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
      // Priced before the transaction opens (the gateway reads the month's spend on its own connection): the estimate
      // the sender was shown, kept with the run.
      const estimate = await estimateReminders(reminderDeps(c), schoolId, today, {
        studentIds: input.studentIds,
        ...plan,
      })
      const { run, next } = await withSchoolFor(c, async (scope) => {
        const sent = await sendReminders(
          scope,
          { enqueue: jobs.enqueue },
          {
            studentIds: input.studentIds,
            paid,
            whatsappOnly,
            today,
            now: clock.now(),
            actor: await feeActor(scope, ctx.actorId, accountName),
            estimatedPaise: estimate.estimatedPaise,
            paidUsable: estimate.paidUsable,
          },
        )
        if (sent.run.id) {
          await audit(scope, ctx, 'fee_reminders.sent', { type: 'fee_reminder_run', id: sent.run.id }, null, {
            date: today,
            students: sent.run.accounts,
            inApp: sent.run.inApp,
            paidChannels: paid,
            ...(input.channel ? { channel: input.channel } : {}),
            paidFamilies: sent.run.paidFamilies,
            estimate: rupeesOfPaise(sent.run.estimatedPaise),
            ...(sent.run.skipped.already_today ? { alreadyRemindedToday: sent.run.skipped.already_today } : {}),
            ...(sent.run.skipped.nothing_due ? { nothingDue: sent.run.skipped.nothing_due } : {}),
            ...(sent.run.skipped.not_reachable ? { notReachable: sent.run.skipped.not_reachable } : {}),
          })
        }
        await completeIdempotentIn(c, scope.tx, 201, sent.run)
        return sent
      })
      // After the commit: without a job queue, hand the messages to the gateway here (once: the dispatch claims the
      // run). Never fails the request: the reminders are in the app, and a failure is logged.
      if (next === 'inline' && run.id) {
        try {
          await dispatchReminders(reminderDeps(c), schoolId, run.id)
        } catch (error) {
          c.var.log.error({ err: error, runId: run.id }, 'fee reminder dispatch failed (the reminders are in the app)')
          // Nothing will try again: the record must not say a paid message went.
          await abandonPaidReminders(reminderDeps(c), schoolId, run.id).catch(() => undefined)
        }
      }
      return c.json(run, 201)
    },
  )

  r.get(
    '/fees/reports/collections',
    permission('finance.view', SCHOOL_ONLY),
    validate('query', rangeQuery),
    async (c) => {
      const today = c.var.deps.clock.todayIST()
      const query = c.req.valid('query')
      return c.json(
        await readSchool(c, async (scope) => collectionReport(scope, rangeOf(query, await yearOrThrow(scope), today))),
      )
    },
  )

  r.get('/fees/reports/outstanding', permission('finance.view', SCHOOL_ONLY), async (c) => {
    needDues(await principalOf(c))
    const today = c.var.deps.clock.todayIST()
    return c.json(await readSchool(c, async (scope) => outstandingReport(scope, await yearOrThrow(scope), today)))
  })

  for (const [path, report] of [
    ['concessions', concessionReport],
    ['cancelled-receipts', cancelledReport],
    ['cheques', chequeReport],
    ['refunds', refundReport],
  ] as const) {
    r.get(
      `/fees/reports/${path}`,
      permission('finance.view', SCHOOL_ONLY),
      validate('query', rangeQuery),
      async (c) => {
        const today = c.var.deps.clock.todayIST()
        const query = c.req.valid('query')
        const body = await readSchool(c, async (scope) =>
          report(scope, rangeOf(query, await yearOrThrow(scope), today)),
        )
        return c.json(body)
      },
    )
  }

  r.post('/fees/exports', permission('finance.export', SCHOOL_ONLY), validate('json', exportBody), async (c) => {
    const input = c.req.valid('json')
    const principal = await principalOf(c)
    const ranged = RANGED_EXPORTS.includes(input.kind)
    // The exports that aren't over a date range read every account's dues.
    if (!ranged) needDues(principal)
    const { db, clock } = c.var.deps
    const schoolId = signedIn(c).schoolId
    const today = clock.todayIST()
    const run: Transaction = (fn) => withSchool(db, schoolId, fn)
    const year = await run(yearOrThrow)
    const range = ranged ? rangeOf(input, year, today) : null
    const plan = await planExport(run, {
      kind: input.kind,
      range,
      filter: { sectionId: input.sectionId, minDays: input.minDays, minDuePaise: input.minDuePaise },
      year,
      today,
      showPhones: canSeeField(principal, 'guardian_phones'),
    })
    // Audited before a byte leaves: who took which report out of ZoCampus, for which dates, and how much of it.
    await withSchoolFor(c, (scope) =>
      audit(scope, auditContextOf(c), 'fee_report.export', { type: 'fee_export', key: input.kind }, null, {
        report: input.kind,
        file: plan.fileName,
        rows: plan.rows,
        ...(range ? { from: range.from, to: range.to } : { asOf: today }),
        ...(input.kind === 'defaulters' && (input.sectionId || input.minDays || input.minDuePaise)
          ? { filtered: true }
          : {}),
      }),
    )
    const encoder = new TextEncoder()
    const log = c.var.log
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await plan.body.next()
          if (next.done) controller.close()
          else controller.enqueue(encoder.encode(next.value))
        } catch (error) {
          // The file is already on its way: it can only be cut short (the download fails), never finished wrong.
          log.error({ err: error, report: input.kind }, 'fee export failed part-way')
          controller.error(error)
        }
      },
      async cancel() {
        await plan.body.return(undefined)
      },
    })
    return c.body(body, 200, {
      'content-type': plan.contentType,
      'content-disposition': `attachment; filename="${plan.fileName}"`,
      'cache-control': 'no-store',
      'x-export-rows': String(plan.rows),
    })
  })

  return r
}
