# email

The SES sending identity for a domain. `domain_name = null` creates nothing. It is used once per account, by
`infra/envs/shared-dns`, for `zocampus.in` (applied 3 Oct 2026). SES identities are per account and region, so staging
and production share it; the environment roots leave `ses_domain_name` null.

When `domain_name` is set:

- `aws_sesv2_email_identity` for the domain, with Easy DKIM (2048-bit).
- A custom MAIL FROM domain, `mail.<domain>`, so that SPF aligns for DMARC.
- With `write_dns_records = true` and `route53_zone_id`, the records go straight into Route 53:
  - 3 DKIM CNAMEs;
  - the MAIL FROM MX (`10 feedback-smtp.<region>.amazonses.com`);
  - the MAIL FROM SPF (`v=spf1 include:amazonses.com -all`);
  - DMARC (`v=DMARC1; p=<dmarc_policy>`, plus `rua=mailto:<dmarc_report_email>` only when one is given).
- Without those settings, the `dns_records` output lists the same records for a DNS host elsewhere.

The account starts in the **SES sandbox**: it can send only to verified addresses, 200 a day. Requesting production
access is a support case the owner files, not a Terraform change. Staging stays limited to `OUTBOUND_ALLOWLIST` regardless
(spec section 5).

Cost: $0.10 per 1,000 emails. The identity itself is free.

Outputs: `dns_records`, `identity`, `identity_arn`. Test: `terraform -chdir=infra/modules/email init -backend=false &&
terraform -chdir=infra/modules/email test` (plan only).
