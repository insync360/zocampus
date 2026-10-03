output "zone_id" {
  description = "Route 53 hosted zone id for the product domain."
  value       = aws_route53_zone.main.zone_id
}

output "name_servers" {
  description = "The four AWS nameservers to enter at GoDaddy (Domain > DNS > Nameservers > \"I'll use my own nameservers\")."
  value       = aws_route53_zone.main.name_servers
}
