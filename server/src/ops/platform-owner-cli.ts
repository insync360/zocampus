// `node dist/platform-owner.js --email <address> [--name <name>] [--reissue]` (scripts/ops/create-platform-owner.sh on
// AWS; locally `npm run platform:owner -- --email ...`): the first platform owner and their one-time enrolment link.
// The link goes to stdout, the log to stderr (./platform-owner.ts has the contract).
import { runPlatformOwner } from './platform-owner'

runPlatformOwner({
  argv: process.argv.slice(2),
  env: process.env,
  stdout: process.stdout,
  logDestination: process.stderr,
}).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  },
)
