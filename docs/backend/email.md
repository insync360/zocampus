# Email: SES, SPF, DKIM and DMARC for zocampus.in

Prompt 21, PRD COM-9. Invites, reset codes and school email go out through Amazon SES in Mumbai (`ap-south-1`), sent from the domain `zocampus.in`, which has SPF, DKIM and DMARC. **The identity and every DNS record below were applied on 3 Oct 2026** (`infra/envs/shared-dns`, task domain-staging). The app still sends nothing through SES: the adapter stays off (the logging stub) until the steps under "Still to do" are done.

## Where things stand

| Piece | State |
|---|---|
| Route 53 hosted zone `zocampus.in` | Exists (`infra/envs/shared-dns`) and is authoritative: the nameservers were switched on 3 Oct 2026. |
| SES domain identity `zocampus.in`, Easy DKIM, custom MAIL FROM `mail.zocampus.in` | **Created 3 Oct 2026** in `infra/envs/shared-dns` (module `infra/modules/email`). One identity for the whole account: SES identities are per account and region, so staging and production share it, and the environment roots leave `ses_domain_name` null. Verification and DKIM were `PENDING` right after the apply. SES checks the DNS records itself, usually within an hour (up to 72 hours). Check with `aws sesv2 get-email-identity --email-identity zocampus.in --region ap-south-1`. |
| The DNS records | **In Route 53**, written by Terraform (table below). |
| The API's SES adapter | Built (`server/src/messaging/ses.ts`). It is wired only with `EMAIL_PROVIDER=ses` and `EMAIL_PROVIDER_APPROVED=true` on staging or production. Until then, email goes to the logging stub. Unchanged by the domain work. |
| SES production access | **Not requested. The owner requests it** (below). Until then SES is in the sandbox: it sends only to verified addresses, 200 a day. |
| The instance role's `ses:SendEmail` | **Not granted yet.** It is a Terraform change to `infra/modules/compute`, listed under "Still to do" below. The identity's ARN is the `ses_identity_arn` output of `infra/envs/shared-dns`. |

## The DNS records (`zocampus.in`)

The SES identity is `zocampus.in`, with Easy DKIM (RSA 2048) and the MAIL FROM domain `mail.zocampus.in`. SES generated the three DKIM tokens when it created the identity. Terraform reads them and writes the records, so nobody types them. `terraform output ses_dns_records` in `infra/envs/shared-dns` lists them.

| Purpose | Name | Type | Value |
|---|---|---|---|
| DKIM 1 | `h6anl2nfhye2noirq2wcdbr4wxa77a65._domainkey.zocampus.in` | CNAME | `h6anl2nfhye2noirq2wcdbr4wxa77a65.dkim.amazonses.com` |
| DKIM 2 | `2bcmpxfraewk6vxvuxm3vjbsr4rw24bt._domainkey.zocampus.in` | CNAME | `2bcmpxfraewk6vxvuxm3vjbsr4rw24bt.dkim.amazonses.com` |
| DKIM 3 | `fq5lowkufu6hxuvdfwye23tscajjkatp._domainkey.zocampus.in` | CNAME | `fq5lowkufu6hxuvdfwye23tscajjkatp.dkim.amazonses.com` |
| MAIL FROM bounce handling | `mail.zocampus.in` | MX | `10 feedback-smtp.ap-south-1.amazonses.com` |
| SPF for the MAIL FROM domain | `mail.zocampus.in` | TXT | `"v=spf1 include:amazonses.com -all"` (only SES uses this name, so `-all`) |
| DMARC (start) | `_dmarc.zocampus.in` | TXT | `"v=DMARC1; p=none"`. There is no `rua`, because no report mailbox exists yet; set `dmarc_report_email` in `infra/envs/shared-dns` once one does. `adkim` and `aspf` default to relaxed. |
| SPF for the apex | `zocampus.in` | TXT | `"v=spf1 -all"`: nothing else sends as `@zocampus.in` (the owner's answer, 3 Oct 2026) |

How these records pass DMARC:

- **SPF** is checked against the envelope sender, which is `mail.zocampus.in` (the custom MAIL FROM). Under relaxed alignment (the default), `mail.zocampus.in` aligns with the From domain `zocampus.in`.
- **DKIM** signs with `d=zocampus.in` through the three CNAMEs, which aligns too. One aligned pass is enough for DMARC; these records give two.
- **DMARC rollout** (`dmarc_policy` in `infra/envs/shared-dns`):
  1. Add a report mailbox (`dmarc_report_email`, or a DMARC report service). Without one, nobody sees the reports.
  2. Start with `p=none` and read the aggregate reports for 2 to 4 weeks.
  3. Move to `quarantine`.
  4. Move to `reject` once only SES (and any other sender you add) appears in the reports.

**Staging uses the same identity.** An earlier plan gave staging its own `staging.zocampus.in` identity, but one account-wide identity is simpler, and staging's protection never came from the identity anyway: on staging the API sends only to `OUTBOUND_ALLOWLIST` (see "Safety" below). If staging's volume ever grows, a configuration set per environment keeps the two apart in the metrics.

## SES production access (the owner requests it)

In the AWS console for `ap-south-1`, open SES, then Account dashboard, then "Request production access". Fill it in as follows:

- **Mail type:** Transactional.
- **Website URL:** `https://zocampus.in`.
- **Use case:** School staff invites, password-reset codes and school notices to parents and staff of the schools that use Zocampus. Every recipient is a person the school registered. Nothing is marketing, and there is no purchased list.
- **Bounces and complaints:** these are tracked through an SES configuration set. Addresses that bounce or complain are suppressed through the SES account-level suppression list.
- **Expected volume:** about 10 schools at launch, a few hundred emails a day.

AWS usually answers within a day. Until then, test only with verified addresses (SES, then Verified identities, then Create identity, then Email address).

## Still to do (not in Prompt 21)

1. ~~Switch the nameservers~~, ~~create the identity~~ and ~~add the records~~: done 3 Oct 2026 (`infra/envs/shared-dns`).
2. **Grant the instance role** `ses:SendEmail` and `ses:SendRawEmail` on `arn:aws:ses:ap-south-1:<account>:identity/zocampus.in`. If a configuration set is used, grant them on `arn:aws:ses:ap-south-1:<account>:configuration-set/<name>` too, with the condition `ses:FromAddress` = the `SES_FROM_ADDRESS` address.
3. **Parameter Store** (per environment, under `/school-os/<env>/`):
   - `EMAIL_PROVIDER=ses`
   - `EMAIL_PROVIDER_APPROVED=true` (set by hand once step 2 is done and production access is granted)
   - `SES_FROM_ADDRESS="Zocampus <no-reply@zocampus.in>"`
   - optionally `SES_CONFIGURATION_SET`
   - `SES_REGION` defaults to `AWS_REGION`
4. **Optional, later:** delivery events. Use a configuration set with an SNS event destination, and an HTTPS subscription to `/api/webhooks/messaging/ses` with SNS signature verification. This needs a `CallbackVerifier` for SES (`server/src/messaging/providers.ts`). Without it, email rows in `message_log` stay at "delivered to SES".

## Safety

- **Development and tests** can't wire SES. `EMAIL_PROVIDER=ses` or `EMAIL_PROVIDER_APPROVED=true` outside `NODE_ENV=production` stops the server at startup (`server/src/messaging/messaging-config.ts`).
- **Staging:** every email goes through the gateway. With SES wired, it reaches only addresses in `OUTBOUND_ALLOWLIST`. Everyone else is logged as `suppressed_staging`, even at a school that is live on staging, such as the demo school. An empty allowlist sends nothing.
- **UAT, Handover and training sandboxes:** they deliver only to the school's own whitelist, in every environment.

## The apex SPF (answered)

The owner confirmed on 3 Oct 2026 that nothing else sends as `@zocampus.in`, so the apex SPF is `v=spf1 -all` and only SES (through `mail.zocampus.in`) can pass. If a mailbox provider (Google Workspace, Zoho) or a helpdesk is added later, change `apex_spf` in `infra/envs/shared-dns` to that provider's include (for example `v=spf1 include:_spf.google.com ~all`), and add the provider's DKIM. The DMARC reports will show anything missed. Note that `vapid_subject` (web push) names `support@zocampus.in`, which has no mailbox yet.
