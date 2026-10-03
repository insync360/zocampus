output "zone_id" {
  description = "Route 53 hosted zone id for the product domain."
  value       = aws_route53_zone.main.zone_id
}

output "name_servers" {
  description = "The four AWS nameservers to enter at GoDaddy (Domain > DNS > Nameservers > \"I'll use my own nameservers\")."
  value       = aws_route53_zone.main.name_servers
}

output "ses_identity_arn" {
  description = "The account-wide SES identity (zocampus.in, ap-south-1): what the instance role's ses:SendEmail grant names."
  value       = module.email.identity_arn
}

output "ses_dns_records" {
  description = "The SES records this root writes to the zone (DKIM, MAIL FROM MX and SPF, DMARC)."
  value       = module.email.dns_records
}
