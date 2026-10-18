# A school locked out

Someone (or a whole school) cannot sign in. Work out which of these it is before changing anything.

## One person

| They see | Meaning | Do |
| --- | --- | --- |
| "Too many failed attempts. Try again in 15 minutes." | 5 wrong passwords or codes in a row locked that phone, sign-in name or authenticator for 15 minutes (`server/src/auth/lockout.ts`). | Wait 15 minutes. There is no unlock button on purpose. Then: staff use "Forgot password"; parents ask for a new code. |
| "Too many requests. Please wait a moment and try again." | A rate limit (429 with Retry-After): codes are limited to 3 per number per 15 minutes and 10 a day; checks to 30 per network address per 15 minutes. | Wait the time it says. See "A whole staff room" below if many people at one school get it. |
| The code never arrives | See [Message provider outage](messaging-outage.md). | |
| "Sign in to continue" again and again | Their session ended: staff sessions last 12 hours unless "remember this device" was ticked; a role was removed; or the school turned on authenticators for admin and accountant. | Sign in again; the school admin checks Settings → Users. |
| "This school is not available" | The school is in Draft or Offboarded (sign-in is closed). | Platform console → Schools → the school: its state and timeline. |

## A whole staff room at once (the morning)

Password and code checks are limited to **30 per network address per 15 minutes**
(`server/src/auth/limits.ts`, `verifyPerIp15m`). A school whose staff all reach us through one office Wi-Fi router
(one public address) and sign in between 7:45 and 8:00 hits this: the 31st person in that quarter-hour is refused
for the rest of it. Staff sessions last 12 hours without "remember this device", so this can happen every morning.
The Prompt 37 sign-in burst test shows it ([load-test.md](load-test.md)).

**Do, now:** ask staff to tick "Remember this device" on their own phones (a 30-day session), and to wait a few
minutes if refused. Parents are not affected (their sessions last 180 days, and codes are per number).

**Decide (owner):** raising the limit, or counting per school as well as per address, is a security trade-off
(it is what slows down someone guessing passwords). Recorded as an open question in the Prompt 37 report.

## The whole school, or every school

- Is the API up? [The first 15 minutes](first-15-minutes.md). A database outage makes every sign-in fail (sign-in
  fails closed when its counters can't be reached: "Sign-in is unavailable right now", 503).
- Is it one school's address only (`https://<school>.zocampus.in` errors)? [Certificates and DNS](certificates-dns.md).
- Was the school suspended (unpaid invoice)? A suspended school can sign in but is read-only (writes answer 423
  `school_suspended`). Platform console → Billing / Schools shows it.

**Escalate** if a whole school is out during the morning and none of the above explains it.
