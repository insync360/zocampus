# Email: SES, SPF, DKIM and DMARC for zocampus.in

Prompt 21, PRD COM-9. Invites, reset codes and school email go out through Amazon SES in Mumbai (`ap-south-1`). They are sent from the verified domain `zocampus.in`, which has SPF, DKIM and DMARC. Nothing here has been applied yet. This page lists what will be added once the domain's nameservers point at Route 53. No Terraform was changed for Prompt 21.

## Where things stand

| Piece | State |
|---|---|
| Route 53 hosted zone `zocampus.in` | Exists (`infra/envs/shared-dns`). It answers only after the nameservers at GoDaddy are switched to the zone's four NS records (`terraform output name_servers` in `infra/envs/shared-dns`). |
| SES domain identity, Easy DKIM, custom MAIL FROM | Written in `infra/modules/email` and created when `ses_domain_name` is set for an environment. Its `ses_dns_records` output lists the records below. They are not yet added to Route 53. |
| The API's SES adapter | Built (`server/src/messaging/ses.ts`). It is wired only with `EMAIL_PROVIDER=ses` and `EMAIL_PROVIDER_APPROVED=true` on staging or production. Until then, email goes to the logging stub. |
| SES production access | **Not requested. The owner requests it** (below). Until then SES is in the sandbox: it sends only to verified addresses, 200 a day. |
| The instance role's `ses:SendEmail` | **Not granted yet.** It is a Terraform change to `infra/modules/compute`, listed under "Still to do" below. |

## The DNS records (production: `zocampus.in`)

The SES identity is `zocampus.in`, with Easy DKIM (RSA 2048) and the MAIL FROM domain `mail.zocampus.in`. SES generates the three DKIM tokens when the identity is created. Read them from `terraform output ses_dns_records` in `infra/envs/production`, and don't type them by hand.

| Purpose | Name | Type | Value |
|---|---|---|---|
| DKIM 1 | `<token1>._domainkey.zocampus.in` | CNAME | `<token1>.dkim.amazonses.com` |
| DKIM 2 | `<token2>._domainkey.zocampus.in` | CNAME | `<token2>.dkim.amazonses.com` |
| DKIM 3 | `<token3>._domainkey.zocampus.in` | CNAME | `<token3>.dkim.amazonses.com` |
| MAIL FROM bounce handling | `mail.zocampus.in` | MX | `10 feedback-smtp.ap-south-1.amazonses.com` |
| SPF for the MAIL FROM domain | `mail.zocampus.in` | TXT | `"v=spf1 include:amazonses.com ~all"` |
| DMARC (start) | `_dmarc.zocampus.in` | TXT | `"v=DMARC1; p=none; rua=mailto:<reports address>; adkim=r; aspf=r; fo=1"` |
| SPF for the apex (see the question below) | `zocampus.in` | TXT | `"v=spf1 -all"` if nothing else sends as `@zocampus.in` |

How these records pass DMARC:

- **SPF** is checked against the envelope sender, which is `mail.zocampus.in` (the custom MAIL FROM). Under relaxed alignment (`aspf=r`), `mail.zocampus.in` aligns with the From domain `zocampus.in`.
- **DKIM** signs with `d=zocampus.in` through the three CNAMEs, which aligns too. One aligned pass is enough for DMARC; these records give two.
- **DMARC rollout:**
  1. Start with `p=none` and read the aggregate reports for 2 to 4 weeks.
  2. Move to `p=quarantine; pct=100`.
  3. Then move to `p=reject` once only SES (and any other sender you add) appears in the reports.
  4. `rua` needs a mailbox that someone reads, or a DMARC report service.

**Staging** uses a subdomain identity, `staging.zocampus.in` (as `infra/envs/production/variables.tf` advises). It gets the same set of records under that name: `<token>._domainkey.staging.zocampus.in`, `mail.staging.zocampus.in` MX and TXT, and `_dmarc.staging.zocampus.in`. Production's reputation and staging's then never mix. On staging the API also sends only to `OUTBOUND_ALLOWLIST` (see "Safety" below).

## SES production access (the owner requests it)

In the AWS console for `ap-south-1`, open SES, then Account dashboard, then "Request production access". Fill it in as follows:

- **Mail type:** Transactional.
- **Website URL:** `https://zocampus.in`.
- **Use case:** School staff invites, password-reset codes and school notices to parents and staff of the schools that use Zocampus. Every recipient is a person the school registered. Nothing is marketing, and there is no purchased list.
- **Bounces and complaints:** these are tracked through an SES configuration set. Addresses that bounce or complain are suppressed through the SES account-level suppression list.
- **Expected volume:** about 10 schools at launch, a few hundred emails a day.

AWS usually answers within a day. Until then, test only with verified addresses (SES, then Verified identities, then Create identity, then Email address).

## Still to do (not in Prompt 21)

1. **Switch the nameservers** at GoDaddy to the zone's NS records. Nothing else on this page works until that is done.
2. **Set `ses_domain_name`** (`zocampus.in` for production, `staging.zocampus.in` for staging), then apply. That creates the identity and its tokens.
3. **Add the records above** to the Route 53 zone. This is a Terraform change: `aws_route53_record` resources from `module.email.dns_records`, plus the apex SPF and DMARC with the `rua` address.
4. **Grant the instance role** `ses:SendEmail` and `ses:SendRawEmail` on `arn:aws:ses:ap-south-1:<account>:identity/zocampus.in`. If a configuration set is used, grant them on `arn:aws:ses:ap-south-1:<account>:configuration-set/<name>` too, with the condition `ses:FromAddress` = the `SES_FROM_ADDRESS` address.
5. **Parameter Store** (per environment, under `/school-os/<env>/`):
   - `EMAIL_PROVIDER=ses`
   - `EMAIL_PROVIDER_APPROVED=true` (set by hand once steps 1 to 4 are done and production access is granted)
   - `SES_FROM_ADDRESS="Zocampus <no-reply@zocampus.in>"`
   - optionally `SES_CONFIGURATION_SET`
   - `SES_REGION` defaults to `AWS_REGION`
6. **Optional, later:** delivery events. Use a configuration set with an SNS event destination, and an HTTPS subscription to `/api/webhooks/messaging/ses` with SNS signature verification. This needs a `CallbackVerifier` for SES (`server/src/messaging/providers.ts`). Without it, email rows in `message_log` stay at "delivered to SES".

## Safety

- **Development and tests** can't wire SES. `EMAIL_PROVIDER=ses` or `EMAIL_PROVIDER_APPROVED=true` outside `NODE_ENV=production` stops the server at startup (`server/src/messaging/messaging-config.ts`).
- **Staging:** every email goes through the gateway. With SES wired, it reaches only addresses in `OUTBOUND_ALLOWLIST`. Everyone else is logged as `suppressed_staging`, even at a school that is live on staging, such as the demo school. An empty allowlist sends nothing.
- **UAT, Handover and training sandboxes:** they deliver only to the school's own whitelist, in every environment.

## Open question for the owner

Will anything else send as `@zocampus.in`, such as Google Workspace or Zoho mailboxes, or a helpdesk?

- **If not**, the apex SPF is `v=spf1 -all`, and only SES (through `mail.zocampus.in`) can pass.
- **If so**, the apex SPF is that provider's include, for example `v=spf1 include:_spf.google.com ~all`, and the provider's DKIM is added too. The DMARC reports will show anything missed.
