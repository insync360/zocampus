locals {
  name       = "school-os-${var.environment}"
  use_domain = var.domain_name != null && var.attach_domain
  aliases    = local.use_domain ? [var.domain_name, "*.${var.domain_name}"] : []
  # Route 53 records (certificate validation, aliases) are written here only when the zone is named.
  manage_dns = var.domain_name != null && var.dns_zone_name != null
}

# ---------------------------------------------------------------------------
# Internal Application Load Balancer (private subnets, no public IPs).
# CloudFront reaches it through a VPC origin; nothing on the internet can.
# ---------------------------------------------------------------------------

resource "aws_lb" "this" {
  name                       = local.name
  load_balancer_type         = "application"
  internal                   = true
  security_groups            = [var.alb_security_group_id]
  subnets                    = var.private_subnet_ids
  idle_timeout               = 60
  drop_invalid_header_fields = true
  enable_deletion_protection = var.alb_deletion_protection
}

resource "aws_lb_target_group" "app" {
  name                 = "${local.name}-app"
  port                 = var.app_port
  protocol             = "HTTP"
  vpc_id               = var.vpc_id
  target_type          = "instance"
  deregistration_delay = 30

  health_check {
    path                = "/api/health"
    protocol            = "HTTP"
    matcher             = "200"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

# HTTP inside the VPC until a domain + certificate exist (see README).
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

# ---------------------------------------------------------------------------
# CloudFront VPC origin -> the internal ALB
# ---------------------------------------------------------------------------

resource "aws_cloudfront_vpc_origin" "alb" {
  vpc_origin_endpoint_config {
    name                   = "${local.name}-alb"
    arn                    = aws_lb.this.arn
    http_port              = 80
    https_port             = 443
    origin_protocol_policy = "http-only"

    origin_ssl_protocols {
      items    = ["TLSv1.2"]
      quantity = 1
    }
  }
}

# When the first VPC origin in a VPC is created, CloudFront creates a
# service-managed security group named "CloudFront-VPCOrigins-Service-SG" in
# that VPC and attaches it to the ENIs it uses to reach the origin. The ALB
# admits only that group. The lookup waits for the VPC origin (depends_on), so
# it is read during apply on the first run.
data "aws_security_group" "cloudfront_vpc_origins" {
  vpc_id = var.vpc_id

  filter {
    name   = "group-name"
    values = ["CloudFront-VPCOrigins-Service-SG"]
  }

  depends_on = [aws_cloudfront_vpc_origin.alb]
}

resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront" {
  security_group_id            = var.alb_security_group_id
  description                  = "HTTP from CloudFront VPC origins"
  referenced_security_group_id = data.aws_security_group.cloudfront_vpc_origins.id
  ip_protocol                  = "tcp"
  from_port                    = 80
  to_port                      = 80
}

# ---------------------------------------------------------------------------
# Optional custom domain: ACM certificate in us-east-1 (CloudFront requirement)
# ---------------------------------------------------------------------------

resource "aws_acm_certificate" "this" {
  count    = var.domain_name == null ? 0 : 1
  provider = aws.us_east_1

  domain_name               = var.domain_name
  subject_alternative_names = ["*.${var.domain_name}"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# The shared public zone (infra/envs/shared-dns), found by name: no remote-state link between the roots. With
# dns_zone_name set, this module writes the certificate's validation record and the alias records itself.
data "aws_route53_zone" "this" {
  count        = local.manage_dns ? 1 : 0
  name         = var.dns_zone_name
  private_zone = false
}

# <domain> and *.<domain> share one validation CNAME (ACM validates a wildcard through its base name), so the options
# are grouped by that name and written once. The keys are the domain names, known at plan time.
resource "aws_route53_record" "acm_validation" {
  for_each = local.manage_dns ? {
    for name, options in {
      for o in aws_acm_certificate.this[0].domain_validation_options : trimprefix(o.domain_name, "*.") => o...
    } : name => options[0]
  } : {}

  zone_id         = data.aws_route53_zone.this[0].zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  ttl             = 300
  records         = [each.value.resource_record_value]
  allow_overwrite = false
}

# Waits until ACM has issued the certificate: through the validation records above when this module manages DNS,
# else once the `acm_validation_records` output has been published at the DNS host by hand.
resource "aws_acm_certificate_validation" "this" {
  count    = local.use_domain ? 1 : 0
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.this[0].arn
  validation_record_fqdns = local.manage_dns ? [for r in aws_route53_record.acm_validation : r.fqdn] : null
}

# ---------------------------------------------------------------------------
# CloudFront
# ---------------------------------------------------------------------------

resource "aws_cloudfront_origin_access_control" "app" {
  name                              = "${local.name}-app"
  description                       = "School OS ${var.environment} app bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# SPA routing on the default (S3) behaviour only: a path whose last segment has
# no file extension is served /index.html. Done in a viewer-request function
# rather than distribution-wide custom error responses, because those would
# also rewrite the API's own 403/404 JSON responses into index.html with 200.
resource "aws_cloudfront_function" "spa_rewrite" {
  name    = "${local.name}-spa-rewrite"
  runtime = "cloudfront-js-2.0"
  comment = "Serve /index.html for client-side routes"
  publish = true
  code = replace(
    replace(file("${path.module}/spa_rewrite.js"), "var ROOT_HOST = ''", "var ROOT_HOST = '${var.root_redirect_url == null || var.domain_name == null ? "" : var.domain_name}'"),
    "var ROOT_REDIRECT = ''", "var ROOT_REDIRECT = '${var.root_redirect_url == null ? "" : var.root_redirect_url}'"
  )
}

# The /api/* behaviour: the origin request policy forwards every viewer header except Host, so this passes the viewer's
# host on as X-Forwarded-Host (always overwriting the client's). The API reads it only with TRUST_FORWARDED_HOST=true,
# which the env root writes from this module's forwards_viewer_host output.
resource "aws_cloudfront_function" "forwarded_host" {
  name    = "${local.name}-forwarded-host"
  runtime = "cloudfront-js-2.0"
  comment = "Pass the viewer Host to the API as X-Forwarded-Host"
  publish = true
  code    = file("${path.module}/forwarded_host.js")
}

data "aws_cloudfront_cache_policy" "caching_optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "caching_disabled" {
  name = "Managed-CachingDisabled"
}

# Forwards every viewer header (except Host), cookie and query string.
data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_response_headers_policy" "security" {
  name    = "${local.name}-security-headers"
  comment = "HSTS, frame-ancestors none, nosniff, referrer policy"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 63072000
      include_subdomains         = true
      preload                    = false
      override                   = true
    }

    # The full CSP is the app's job (Prompt 36); this guarantees clickjacking
    # protection on every response, including static files.
    content_security_policy {
      content_security_policy = "frame-ancestors 'none'"
      override                = false
    }

    frame_options {
      frame_option = "DENY"
      override     = true
    }

    content_type_options {
      override = true
    }

    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }

  dynamic "custom_headers_config" {
    for_each = var.noindex ? [1] : []
    content {
      items {
        header   = "X-Robots-Tag"
        value    = "noindex, nofollow"
        override = true
      }
    }
  }
}

# Prompt 36 (applied only with the owner's OK, and only once app_csp_files_origin is set): the app's pages get the
# full Content-Security-Policy as a header (the build already carries it as a meta tag; a header adds frame-ancestors,
# applies to the offline page and the service worker's files, and names this environment's own files bucket). The
# policy text is scripts/security/csp.ts appCsp({ form: 'header' }); infra-csp.test.ts fails if the two drift. The
# /api/* behaviour keeps the shared policy above, so the API's own default-src 'none' still wins there.
locals {
  app_csp = var.app_csp_files_origin == null ? null : join("; ", [
    "default-src 'self'",
    "script-src 'self' https://checkout.razorpay.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://cdn.razorpay.com",
    "connect-src 'self' ${coalesce(var.app_csp_files_origin, "-")} https://api.razorpay.com https://lumberjack.razorpay.com",
    "frame-src https://api.razorpay.com https://checkout.razorpay.com",
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ])
  app_permissions_policy = "camera=(), microphone=(), geolocation=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=(), display-capture=(), interest-cohort=(), payment=(self \"https://api.razorpay.com\")"
}

resource "aws_cloudfront_response_headers_policy" "app" {
  count   = local.app_csp == null ? 0 : 1
  name    = "${local.name}-app-headers"
  comment = "The app's pages: CSP, HSTS, framing, nosniff, referrer, permissions"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 63072000
      include_subdomains         = true
      preload                    = false
      override                   = true
    }

    content_security_policy {
      content_security_policy = local.app_csp
      override                = true
    }

    frame_options {
      frame_option = "DENY"
      override     = true
    }

    content_type_options {
      override = true
    }

    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }

  custom_headers_config {
    items {
      header   = "Permissions-Policy"
      value    = local.app_permissions_policy
      override = true
    }

    items {
      header   = "Cross-Origin-Opener-Policy"
      value    = "same-origin-allow-popups"
      override = true
    }

    dynamic "items" {
      for_each = var.noindex ? [1] : []
      content {
        header   = "X-Robots-Tag"
        value    = "noindex, nofollow"
        override = true
      }
    }
  }
}

resource "aws_cloudfront_distribution" "this" {
  enabled             = true
  comment             = "School OS ${var.environment}"
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  price_class         = var.price_class
  default_root_object = "index.html"
  aliases             = local.aliases
  wait_for_deployment = false

  origin {
    origin_id                = "app-s3"
    domain_name              = var.app_bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.app.id
  }

  origin {
    origin_id   = "api-alb"
    domain_name = aws_lb.this.dns_name

    # Private path to the internal ALB; the protocol (HTTP for now) is set on
    # the VPC origin.
    vpc_origin_config {
      vpc_origin_id            = aws_cloudfront_vpc_origin.alb.id
      origin_read_timeout      = 60
      origin_keepalive_timeout = 5
    }
  }

  default_cache_behavior {
    target_origin_id           = "app-s3"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.caching_optimized.id
    response_headers_policy_id = local.app_csp == null ? aws_cloudfront_response_headers_policy.security.id : aws_cloudfront_response_headers_policy.app[0].id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.spa_rewrite.arn
    }
  }

  ordered_cache_behavior {
    path_pattern               = "/api/*"
    target_origin_id           = "api-alb"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.caching_disabled.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.forwarded_host.arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = !local.use_domain
    acm_certificate_arn            = local.use_domain ? aws_acm_certificate_validation.this[0].certificate_arn : null
    ssl_support_method             = local.use_domain ? "sni-only" : null
    minimum_protocol_version       = local.use_domain ? "TLSv1.2_2021" : null
  }
}

# App bucket policy: CloudFront (this distribution only) may read; TLS only.
data "aws_iam_policy_document" "app_bucket" {
  statement {
    sid       = "AllowCloudFrontRead"
    actions   = ["s3:GetObject"]
    resources = ["${var.app_bucket_arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.this.arn]
    }
  }

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [var.app_bucket_arn, "${var.app_bucket_arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "app" {
  bucket = var.app_bucket_name
  policy = data.aws_iam_policy_document.app_bucket.json
}

# ---------------------------------------------------------------------------
# DNS: <domain> and *.<domain> -> this distribution (IPv4 and IPv6), in the shared zone. Written only once the aliases
# are on the distribution (attach_domain), so a name never points at a distribution that would refuse it.
# ---------------------------------------------------------------------------

resource "aws_route53_record" "alias" {
  for_each = local.manage_dns && local.use_domain ? {
    for pair in setproduct(local.aliases, ["A", "AAAA"]) : "${pair[0]} ${pair[1]}" => { name = pair[0], type = pair[1] }
  } : {}

  zone_id = data.aws_route53_zone.this[0].zone_id
  name    = each.value.name
  type    = each.value.type

  alias {
    name                   = aws_cloudfront_distribution.this.domain_name
    zone_id                = aws_cloudfront_distribution.this.hosted_zone_id
    evaluate_target_health = false
  }
}
