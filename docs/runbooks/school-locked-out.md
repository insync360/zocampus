# A school locked out

Someone (or a whole school) cannot sign in. Work out which of these it is before changing anything.

## One person

| They see | Meaning | Do |
| --- | --- | --- |
| "Too many failed attempts. Try again in 15 minutes." | 10 wrong staff passwords, or 5 wrong codes (parent codes, authenticator) or platform passwords, in a row locked that sign-in name, account, phone or authenticator for 15 minutes (`server/src/auth/lockout.ts`). Colleagues on the same network are not affected. | Wait 15 minutes. There is no unlock button on purpose. Then: staff use "Forgot password"; parents ask for a new code. |
| "Too many requests. Please wait a moment and try again." | A rate limit (429 with Retry-After): codes are limited to 3 per number per 15 minutes and 10 a day; parent code checks to 30 per network address per 15 minutes; staff passwords to 300 **failed** checks per network address per 15 minutes (a backstop that a staff room's successful sign-ins don't use up) and 1,000 checks in all; the platform console to 30 checks per address. | Wait the time it says. See "A whole staff room" below if many people at one school get it. |
| The code never arrives | See [Message provider outage](messaging-outage.md). | |
| "Sign in to continue" again and again | Their session ended: staff sessions last 12 hours unless "remember this device" was ticked; a role was removed; or the school turned on authenticators for admin and accountant. | Sign in again; the school admin checks Settings → Users. |
| "This school is not available" | The school is in Draft or Offboarded (sign-in is closed). | Platform console → Schools → the school: its state and timeline. |

## A whole staff room at once (the morning)

Until 9 Dec 2026, staff password checks were limited to 30 per network address per 15 minutes, successes included,
so a school whose staff all reach us through one office router locked out its 31st person every morning (the
Prompt 37 sign-in burst test, [load-test.md](load-test.md)). The owner decided to limit **per person** instead:

- 10 failed passwords for one sign-in name or account in 15 minutes lock that account (only) for 15 minutes.
- The network address is only a backstop: 300 **failed** password or authenticator checks per address per 15 minutes
  (`server/src/auth/limits.ts`, `passwordFailPerIp15m`). A successful sign-in hands its count back (the first 3 per
  person per quarter-hour), and every check, successes included, counts toward 1,000 per address.

So a whole staff room refused with "Too many requests" means about 300 wrong passwords from that school's address
within a quarter-hour: something there is guessing (a misconfigured script, a shared device, an attack). **Do:** look
at the school's audit log (`auth.sign_in_failed`, `auth.lockout`) for the names being tried, wait for the window to
pass, and escalate if it repeats. Parents are not affected (codes are per number).

## The whole school, or every school

- Is the API up? [The first 15 minutes](first-15-minutes.md). A database outage makes every sign-in fail (sign-in
  fails closed when its counters can't be reached: "Sign-in is unavailable right now", 503).
- Is it one school's address only (`https://<school>.zocampus.in` errors)? [Certificates and DNS](certificates-dns.md).
- Was the school suspended (unpaid invoice)? A suspended school can sign in but is read-only (writes answer 423
  `school_suspended`). Platform console → Billing / Schools shows it.

**Escalate** if a whole school is out during the morning and none of the above explains it.
