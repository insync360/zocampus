# SES domain identity with Easy DKIM. Created only when domain_name is set.
resource "aws_sesv2_email_identity" "domain" {
  count = var.domain_name == null ? 0 : 1

  email_identity = var.domain_name

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

# Custom MAIL FROM (mail.<domain>) so SPF aligns for DMARC.
resource "aws_sesv2_email_identity_mail_from_attributes" "domain" {
  count = var.domain_name == null ? 0 : 1

  email_identity         = aws_sesv2_email_identity.domain[0].email_identity
  mail_from_domain       = "mail.${var.domain_name}"
  behavior_on_mx_failure = "USE_DEFAULT_VALUE"
}

data "aws_region" "current" {}

locals {
  mail_from = var.domain_name == null ? null : "mail.${var.domain_name}"
  dmarc     = "v=DMARC1; p=${var.dmarc_policy}${var.dmarc_report_email == null ? "" : "; rua=mailto:${var.dmarc_report_email}"}"
  # Records go into Route 53 only with write_dns_records (a plan-time bool: it decides counts; the zone id may be unknown
  # until apply).
  write_dns = var.domain_name != null && var.write_dns_records
}

# ---------------------------------------------------------------------------
# DNS (with route53_zone_id): the records the dns_records output lists.
# ---------------------------------------------------------------------------

# Easy DKIM: three CNAMEs, <token>._domainkey.<domain> -> <token>.dkim.amazonses.com. SES always issues three tokens,
# which are unknown until the identity exists, so the records are counted rather than keyed by token.
resource "aws_route53_record" "dkim" {
  count = local.write_dns ? 3 : 0

  zone_id = var.route53_zone_id
  name    = "${aws_sesv2_email_identity.domain[0].dkim_signing_attributes[0].tokens[count.index]}._domainkey.${var.domain_name}"
  type    = "CNAME"
  ttl     = 1800
  records = ["${aws_sesv2_email_identity.domain[0].dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com"]
}

# Custom MAIL FROM: bounces come back to SES's feedback endpoint for this region, and SPF for the envelope sender
# (mail.<domain>) allows only SES. Relaxed DMARC alignment accepts mail.<domain> for From: @<domain>.
resource "aws_route53_record" "mail_from_mx" {
  count = local.write_dns ? 1 : 0

  zone_id = var.route53_zone_id
  name    = local.mail_from
  type    = "MX"
  ttl     = 1800
  records = ["10 feedback-smtp.${data.aws_region.current.region}.amazonses.com"]
}

resource "aws_route53_record" "mail_from_spf" {
  count = local.write_dns ? 1 : 0

  zone_id = var.route53_zone_id
  name    = local.mail_from
  type    = "TXT"
  ttl     = 1800
  records = ["v=spf1 include:amazonses.com -all"]
}

resource "aws_route53_record" "dmarc" {
  count = local.write_dns ? 1 : 0

  zone_id = var.route53_zone_id
  name    = "_dmarc.${var.domain_name}"
  type    = "TXT"
  ttl     = 1800
  records = [local.dmarc]
}
