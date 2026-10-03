# terraform test (plan only, no AWS calls): the SES identity and its DNS records.
# Run: terraform -chdir=infra/modules/email init -backend=false && terraform -chdir=infra/modules/email test

provider "aws" {
  region                      = "ap-south-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

run "no_domain_creates_nothing" {
  command = plan

  assert {
    condition     = length(aws_sesv2_email_identity.domain) == 0 && length(aws_route53_record.dkim) == 0 && length(aws_route53_record.dmarc) == 0
    error_message = "no identity and no record without a domain"
  }
}

run "zocampus_identity_with_records" {
  command = plan

  variables {
    domain_name       = "zocampus.in"
    write_dns_records = true
    route53_zone_id   = "Z038277367HXAF2ECN4V"
  }

  assert {
    condition     = aws_sesv2_email_identity.domain[0].email_identity == "zocampus.in" && aws_sesv2_email_identity.domain[0].dkim_signing_attributes[0].next_signing_key_length == "RSA_2048_BIT"
    error_message = "the identity is zocampus.in with 2048-bit Easy DKIM"
  }

  assert {
    condition     = length(aws_route53_record.dkim) == 3 && alltrue([for r in aws_route53_record.dkim : r.type == "CNAME"])
    error_message = "three DKIM CNAMEs"
  }

  assert {
    condition     = aws_sesv2_email_identity_mail_from_attributes.domain[0].mail_from_domain == "mail.zocampus.in"
    error_message = "the MAIL FROM domain is mail.zocampus.in"
  }

  assert {
    condition = (
      aws_route53_record.mail_from_mx[0].name == "mail.zocampus.in" &&
      aws_route53_record.mail_from_mx[0].records == toset(["10 feedback-smtp.ap-south-1.amazonses.com"]) &&
      aws_route53_record.mail_from_spf[0].records == toset(["v=spf1 include:amazonses.com -all"])
    )
    error_message = "MAIL FROM: the region's SES feedback MX, and an SPF record that allows only SES"
  }

  assert {
    condition     = aws_route53_record.dmarc[0].name == "_dmarc.zocampus.in" && aws_route53_record.dmarc[0].records == toset(["v=DMARC1; p=none"])
    error_message = "DMARC starts at p=none, with no rua when there is no report mailbox"
  }
}

run "dmarc_with_a_report_mailbox" {
  command = plan

  variables {
    domain_name        = "zocampus.in"
    write_dns_records  = true
    route53_zone_id    = "Z038277367HXAF2ECN4V"
    dmarc_policy       = "quarantine"
    dmarc_report_email = "dmarc@zocampus.in"
  }

  assert {
    condition     = aws_route53_record.dmarc[0].records == toset(["v=DMARC1; p=quarantine; rua=mailto:dmarc@zocampus.in"])
    error_message = "the policy and the rua address go into the record"
  }
}

run "records_listed_without_writing_them" {
  command = plan

  variables {
    domain_name = "zocampus.in"
  }

  assert {
    condition     = length(aws_route53_record.dkim) == 0 && length(aws_route53_record.mail_from_mx) == 0
    error_message = "without write_dns_records no record is written (the dns_records output lists them)"
  }
}

run "bad_dmarc_policy_is_refused" {
  command = plan

  variables {
    domain_name  = "zocampus.in"
    dmarc_policy = "monitor"
  }

  expect_failures = [var.dmarc_policy]
}
