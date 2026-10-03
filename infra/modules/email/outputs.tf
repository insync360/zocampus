output "dns_records" {
  description = "DNS records to add at the domain's DNS host (DKIM, MAIL FROM MX + SPF, DMARC)."
  value = var.domain_name == null ? [] : concat(
    [
      for token in aws_sesv2_email_identity.domain[0].dkim_signing_attributes[0].tokens : {
        name  = "${token}._domainkey.${var.domain_name}"
        type  = "CNAME"
        value = "${token}.dkim.amazonses.com"
      }
    ],
    [
      {
        name  = local.mail_from
        type  = "MX"
        value = "10 feedback-smtp.${data.aws_region.current.region}.amazonses.com"
      },
      {
        name  = local.mail_from
        type  = "TXT"
        value = "v=spf1 include:amazonses.com -all"
      },
      {
        name  = "_dmarc.${var.domain_name}"
        type  = "TXT"
        value = local.dmarc
      },
    ]
  )
}

output "identity" {
  description = "The SES identity (the domain), or null."
  value       = var.domain_name == null ? null : aws_sesv2_email_identity.domain[0].email_identity
}

output "identity_arn" {
  description = "For the instance role's ses:SendEmail grant (docs/backend/email.md)."
  value       = var.domain_name == null ? null : aws_sesv2_email_identity.domain[0].arn
}
