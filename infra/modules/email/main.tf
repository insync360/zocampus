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
