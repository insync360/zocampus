// Time budgets in tests (the ReDoS guards: redaction and crafted request paths). They catch work that grows
// superlinearly, which costs the same on every run: a catastrophic pattern on 8 KB takes far longer than the budget
// each time. Wall-clock time also counts the moments the worker is descheduled, and with other suites loading the
// machine a single 0.03 ms replace measured 34 ms. Being preempted only ever adds time, so the fastest of a few runs is
// the code's own cost.

const RUNS = 5

/** The fastest of `runs` calls, in ms. */
export function fastestMs(run: () => void, runs = RUNS): number {
  let best = Infinity
  for (let i = 0; i < runs; i++) {
    const started = performance.now()
    run()
    best = Math.min(best, performance.now() - started)
  }
  return best
}

/** The fastest of `runs` awaited calls, in ms. */
export async function fastestMsAsync(run: () => Promise<unknown>, runs = RUNS): Promise<number> {
  let best = Infinity
  for (let i = 0; i < runs; i++) {
    const started = performance.now()
    await run()
    best = Math.min(best, performance.now() - started)
  }
  return best
}
