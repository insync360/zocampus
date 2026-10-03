output "cloudfront_domain_name" {
  description = "The staging/production URL while there is no custom domain: https://<this>."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "cloudfront_distribution_id" {
  description = "For cache invalidations after an app deploy."
  value       = aws_cloudfront_distribution.this.id
}

output "cloudfront_distribution_arn" {
  value = aws_cloudfront_distribution.this.arn
}

output "alb_arn" {
  value = aws_lb.this.arn
}

output "alb_arn_suffix" {
  description = "For CloudWatch metrics (LoadBalancer dimension)."
  value       = aws_lb.this.arn_suffix
}

output "alb_dns_name" {
  value = aws_lb.this.dns_name
}

output "vpc_origin_id" {
  value = aws_cloudfront_vpc_origin.alb.id
}

output "target_group_arn" {
  value = aws_lb_target_group.app.arn
}

output "target_group_arn_suffix" {
  description = "For CloudWatch metrics (TargetGroup dimension)."
  value       = aws_lb_target_group.app.arn_suffix
}

output "acm_validation_records" {
  description = "DNS records to add at the domain's DNS host so ACM can issue the certificate."
  value = var.domain_name == null ? [] : [
    for o in aws_acm_certificate.this[0].domain_validation_options : {
      name  = o.resource_record_name
      type  = o.resource_record_type
      value = o.resource_record_value
    }
  ]
}

output "forwards_viewer_host" {
  description = "True: /api/* requests carry the viewer's host in X-Forwarded-Host (always overwritten at the edge), so the API may trust it (TRUST_FORWARDED_HOST)."
  # A literal: the module always creates the function and attaches it to /api/*. (A value computed from the function
  # would be unknown until apply, and params uses it to decide which parameters exist, which must be known at plan.)
  value = true
}

output "cloudfront_hosted_zone_id" {
  description = "CloudFront's Route 53 zone id, for alias records."
  value       = aws_cloudfront_distribution.this.hosted_zone_id
}

output "aliases" {
  description = "Host names attached to the distribution (empty without a domain)."
  value       = local.aliases
}
