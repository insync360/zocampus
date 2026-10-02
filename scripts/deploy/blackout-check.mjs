#!/usr/bin/env node
// Production deploy blackout check (docs/backend/deploy.md, "Blackout rule"). No dependencies: it runs on a bare
// GitHub runner before npm ci.
//
// A deploy is blocked when, in Asia/Kolkata (IST, UTC+05:30 all year):
//   - it is 07:30–09:59 on a school day (Monday to Saturday), or
//   - the IST date is listed in infra/blackout-dates.txt (fee due dates, results days, exam days).
//
// Usage:
//   node scripts/deploy/blackout-check.mjs [--now <ISO 8601 with offset>] [--dates-file <path>] [--override "<reason>"]
//
// Exit codes: 0 = deploy allowed (or overridden), 1 = inside a blackout, 2 = bad input (bad flag, bad --now,
// missing or malformed dates file). A malformed dates file fails closed so a typo never silently allows a deploy.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const DEFAULT_DATES_FILE = fileURLToPath(new URL('../../infra/blackout-dates.txt', import.meta.url))
const WINDOW_START = 7 * 60 + 30 // 07:30 IST, inclusive
const WINDOW_END = 10 * 60 // 10:00 IST, exclusive
const SCHOOL_DAYS = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])

class UsageError extends Error {}

function parseArgs(argv) {
  const args = { now: undefined, datesFile: DEFAULT_DATES_FILE, override: undefined }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (flag !== '--now' && flag !== '--dates-file' && flag !== '--override') {
      throw new UsageError(`unknown argument: ${flag}`)
    }
    if (value === undefined) throw new UsageError(`${flag} needs a value`)
    i++
    if (flag === '--now') args.now = value
    else if (flag === '--dates-file') args.datesFile = value
    else args.override = value
  }
  return args
}

function parseNow(value) {
  if (value === undefined) return new Date()
  // Require an explicit offset (Z or ±hh:mm): without one, Date reads the string in the runner's local time zone.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new UsageError(`--now must be ISO 8601 with a time zone, e.g. 2026-10-05T08:00:00+05:30 (got "${value}")`)
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new UsageError(`--now is not a valid date: ${value}`)
  return date
}

function istParts(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  )
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    time: `${parts.hour}:${parts.minute}`,
  }
}

function isRealDate(ymd) {
  const date = new Date(`${ymd}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === ymd
}

function readBlackoutDates(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new UsageError(`cannot read the blackout dates file ${path}: ${error.message}`)
  }
  const dates = new Set()
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/#.*$/, '').trim()
    if (line === '') return
    if (!/^\d{4}-\d{2}-\d{2}$/.test(line) || !isRealDate(line)) {
      throw new UsageError(`${path} line ${index + 1}: expected one YYYY-MM-DD date, got "${raw.trim()}"`)
    }
    dates.add(line)
  })
  return dates
}

function check(args) {
  const now = parseNow(args.now)
  const ist = istParts(now)
  const dates = readBlackoutDates(args.datesFile)
  if (args.override !== undefined && args.override.trim() === '') {
    throw new UsageError('--override needs a reason')
  }

  const reasons = []
  if (dates.has(ist.date)) reasons.push(`${ist.date} is listed in the blackout dates file`)
  if (SCHOOL_DAYS.has(ist.weekday) && ist.minutes >= WINDOW_START && ist.minutes < WINDOW_END) {
    reasons.push(`${ist.weekday} ${ist.time} IST is inside the 07:30–10:00 school-morning window`)
  }

  const at = `${ist.weekday} ${ist.date} ${ist.time} IST (${now.toISOString()})`
  if (reasons.length === 0) {
    console.log(`Deploy window open: ${at}.`)
    return 0
  }
  if (args.override !== undefined) {
    console.log(`::warning title=Blackout overridden::${reasons.join('; ')}. Override reason: ${args.override.trim()}`)
    return 0
  }
  console.error(`::error title=Deploy blackout::${reasons.join('; ')}. Now: ${at}.`)
  console.error('Deploy again outside the blackout, or pass an override reason for an emergency.')
  return 1
}

try {
  process.exitCode = check(parseArgs(process.argv.slice(2)))
} catch (error) {
  if (!(error instanceof UsageError)) throw error
  console.error(`::error title=Blackout check::${error.message}`)
  process.exitCode = 2
}
