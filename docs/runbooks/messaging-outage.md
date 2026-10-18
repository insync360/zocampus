# Message provider outage

Every message goes through one gateway (`docs/backend/messaging.md`). Today:

| Channel | Provider | If it is down |
| --- | --- | --- |
| Push (bell on the phone) | the browsers' push services (web push) | Notifications still appear in the app's bell when it is opened. |
| Email | Amazon SES (when approved) | Emails are lost for that time; nothing queues them for later. |
| SMS, WhatsApp | **none chosen yet** (the logging stub) | Nothing is sent anywhere yet. |
| Sign-in codes for parents | WhatsApp, falling back to SMS, when those exist; **today: the server log on staging only** | Parents can't sign in with a code. |

## How to check

1. What did the gateway do with recent messages? The platform console → Schools → the school → **Go-live** tab
   (its message log), or the `message_log` table: each send's channel, status (`sent`, `failed`, `suppressed_*`)
   and cost.
2. `suppressed_staging`, `suppressed_uat`, `suppressed_channel_off` or `capped` are **not outages**: staging only
   sends to `OUTBOUND_ALLOWLIST`; a school in UAT only to its whitelist; a school can switch a paid channel off; the
   monthly cap was reached (platform console → the school → Settings tab shows the cap).
3. Many `failed` for one channel: the provider. Its status page, and the API log **[not run]**:
   ```sh
   aws logs tail /school-os/production/app --region ap-south-1 --since 30m --filter-pattern '"messaging"'
   ```
4. Email: SES console → Account dashboard (sending paused? bounce or complaint rate too high?).

## What to do

- **Push or email provider down:** wait; post a status notice so schools know reminders may be late. Do not resend
  circulars by hand: "Resend to failed" on the console's Sent tab does it once the provider is back.
- **SES paused our sending** (bounces or complaints): the owner deals with AWS; tell schools email is paused.
- **Parents can't get sign-in codes:** parents already signed in are not affected (sessions last 180 days). New
  parents wait; there is no way to sign a parent in without a code, by design.
- **The cap was reached:** the platform team can raise it (platform console → the school → Settings tab), with the
  school's agreement (it is billed).

**Escalate** if codes are failing for every parent during the morning.
