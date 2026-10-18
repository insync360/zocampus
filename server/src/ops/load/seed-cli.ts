// `npm run load:seed -- <seed|sessions|reset-registers|cleanup|status> [options]`: the load test's synthetic schools
// (./seed.ts has the contract; ./guards.ts decides where it may run). Never part of a release archive.
import { runLoadSeed } from './seed'

runLoadSeed({ argv: process.argv.slice(2), env: process.env, out: (line) => console.log(line) }).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error)
    process.exitCode = 1
  },
)
