# Shared DNS: the public Route 53 hosted zone for the product domain, used by every environment.
#
# It lives in its own root (and state key) rather than in envs/staging or envs/production, so tearing an environment
# down can never delete the zone; a re-created zone gets new nameservers, which would mean changing them at GoDaddy
# again and waiting for the delegation to propagate.
#
# The environments add their own records to this zone later (ACM validation, <school>.<domain>, CloudFront aliases,
# SES). They find it by name: data "aws_route53_zone" { name = "zocampus.in", private_zone = false }.

resource "aws_route53_zone" "main" {
  name    = var.domain_name
  comment = "Zocampus product domain (shared by staging and production; infra/envs/shared-dns)"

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
