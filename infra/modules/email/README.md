# email

The SES sending identity. **Disabled until there is a domain** (`domain_name = null` creates nothing).

When `domain_name` is set:

- `aws_sesv2_email_identity` for the domain with Easy DKIM (2048-bit).
- A custom MAIL FROM domain `mail.<domain>`, so SPF aligns for DMARC.
- The `dns_records` output lists everything to add at the DNS host: 3 DKIM CNAMEs, the MAIL FROM MX and SPF TXT, and a starting DMARC record (`p=none`; tighten to `quarantine` once reports are clean).

The new account starts in the **SES sandbox** (it can only send to verified addresses, 200 a day). Requesting production access is a support case the user files; it is not Terraform. Staging must stay limited to whitelisted recipients regardless (spec section 5).

Cost: $0.10 per 1,000 emails; the identity itself is free.

Outputs: `dns_records`.
