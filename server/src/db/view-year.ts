// The academic year a request reads (Prompt 34; PRD CORE-6). Every "this year" query resolves through Postgres's
// app_year_id() (migration 0033): the school's current year, or the year named by the transaction's app.view_year,
// which withSchool sets from here. The value is the request's own (AsyncLocalStorage, entered by the viewYear
// middleware for one request), so nothing needs to be threaded through the repositories; work outside a request
// (jobs, the seed) has no store and always works in the current year.
import { AsyncLocalStorage } from 'node:async_hooks'

const store = new AsyncLocalStorage<{ label: string }>()

/** The year label the current request asked to read ("2026-27"), or '' for the school's current year. */
export function viewYearLabel(): string {
  return store.getStore()?.label ?? ''
}

/** Runs `fn` reading the school's year `label` instead of the current one. Only the viewYear middleware calls it. */
export function runInViewYear<T>(label: string, fn: () => T): T {
  return store.run({ label }, fn)
}
