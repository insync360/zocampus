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
        name  = "mail.${var.domain_name}"
        type  = "MX"
        value = "10 feedback-smtp.${data.aws_region.current.region}.amazonses.com"
      },
      {
        name  = "mail.${var.domain_name}"
        type  = "TXT"
        value = "v=spf1 include:amazonses.com ~all"
      },
      {
        name  = "_dmarc.${var.domain_name}"
        type  = "TXT"
        value = var.dmarc_report_email == null ? "v=DMARC1; p=none" : "v=DMARC1; p=none; rua=mailto:${var.dmarc_report_email}"
      },
    ]
  )
}
