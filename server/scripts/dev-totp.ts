// Local development only: prints the current authenticator code for a local platform sign-in, from the secret in
// .env, so the console can be tried without an authenticator app. It prints the six digits and nothing else (never
// the secret).
//
//   npx tsx --env-file=.env server/scripts/dev-totp.ts            the owner   (DEMO_PLATFORM_TOTP_SECRET)
//   npx tsx --env-file=.env server/scripts/dev-totp.ts support    the support user (DEMO_SUPPORT_TOTP_SECRET)
import { base32Decode, totpAt, TOTP_STEP_SECONDS } from '../src/auth/crypto'

const who = process.argv[2] === 'support' ? 'DEMO_SUPPORT_TOTP_SECRET' : 'DEMO_PLATFORM_TOTP_SECRET'
const secret = process.env[who]
if (process.env.NODE_ENV === 'production') {
  console.error('dev-totp is for local development only.')
  process.exit(1)
}
if (!secret) {
  console.error(`${who} is not set in .env (run npm run db:seed first).`)
  process.exit(1)
}
console.log(totpAt(base32Decode(secret), Math.floor(Date.now() / 1000 / TOTP_STEP_SECONDS)))
