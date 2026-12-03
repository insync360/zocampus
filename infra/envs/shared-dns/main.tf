# Shared DNS: the public Route 53 hosted zone for the product domain, used by every environment.
#
# It lives in its own root (and state key) rather than in envs/staging or envs/production, so tearing an environment
# down can never delete the zone; a re-created zone gets new nameservers, which would mean changing them at GoDaddy
# again and waiting for the delegation to propagate.
#
# The environments write their own records to this zone (ACM validation and the CloudFront aliases, through
# modules/edge with dns_zone_name). They find it by name: data "aws_route53_zone" { name = "zocampus.in",
# private_zone = false }. The account-wide records (SES, apex SPF) are written here, below.

resource "aws_route53_zone" "main" {
  name    = var.domain_name
  comment = "ZoCampus product domain (shared by staging and production; infra/envs/shared-dns)"

  lifecycle {
    prevent_destroy = true
  }
}

# Only Amazon's CA (ACM) may issue certificates for the domain and its subdomains. "issuewild" isn't set, so the
# "issue" list also governs wildcard certificates. amazon.com, amazontrust.com, awstrust.com and amazonaws.com are
# all ACM's documented CAA names; the first two are enough.
resource "aws_route53_record" "caa" {
  zone_id = aws_route53_zone.main.zone_id
  name    = var.domain_name
  type    = "CAA"
  ttl     = 3600
  records = [
    "0 issue \"amazon.com\"",
    "0 issue \"amazontrust.com\"",
  ]
}

# ---------------------------------------------------------------------------
# Email: the SES identity for zocampus.in (Mumbai), with Easy DKIM, the custom MAIL FROM mail.zocampus.in, and DMARC.
# SES identities belong to the account and region, not to an environment, so the one identity serves staging and
# production and lives here with the zone. Staging never reaches real people anyway: the API sends only to
# OUTBOUND_ALLOWLIST there (docs/backend/email.md). Production access (out of the SES sandbox) is the owner's request.
# ---------------------------------------------------------------------------

module "email" {
  source = "../../modules/email"

  domain_name        = var.domain_name
  write_dns_records  = true
  route53_zone_id    = aws_route53_zone.main.zone_id
  dmarc_policy       = var.dmarc_policy
  dmarc_report_email = var.dmarc_report_email
}

# SPF for the apex. Nothing sends as @zocampus.in from the apex's own envelope (SES uses mail.zocampus.in), so the
# apex allows no sender at all. If a mailbox provider (Google Workspace, Zoho) or a helpdesk is added, replace it with
# that provider's include, and add the provider's DKIM. Only one SPF record may exist per name, and Route 53 holds one
# TXT record set per name: any other apex TXT (a site verification) goes in apex_site_verifications, not in a second
# aws_route53_record.
resource "aws_route53_record" "apex_spf" {
  count = var.apex_spf == null && length(var.apex_site_verifications) == 0 ? 0 : 1

  zone_id = aws_route53_zone.main.zone_id
  name    = var.domain_name
  type    = "TXT"
  ttl     = 3600
  records = concat(var.apex_spf == null ? [] : [var.apex_spf], var.apex_site_verifications)
}
