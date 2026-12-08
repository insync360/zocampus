# edge

The **internal** Application Load Balancer, the CloudFront VPC origin that reaches it, and the CloudFront distribution.

## Request path

```
viewer --HTTPS--> CloudFront (*.cloudfront.net certificate, or the product domain later)
   ├─ default  ──> S3 app bucket (OAC, SigV4)            cache: Managed-CachingOptimized
   └─ /api/*   ──> VPC origin ──HTTP:80──> internal ALB (private subnets) ──> target group (app port, /api/health)
                                                cache: Managed-CachingDisabled
```

- **Internal ALB:** `internal = true`, in the **private** subnets, so it has no public IP addresses and no internet route. It has one HTTP:80 listener that forwards to the target group, and `drop_invalid_header_fields` is on.
- **CloudFront VPC origin** (`aws_cloudfront_vpc_origin`): CloudFront reaches the internal ALB privately over AWS's network, through ENIs it places in the VPC. There is no extra CloudFront charge for VPC origins. The VPC needs an internet gateway, which it has; AWS requires one for VPC origins even though this traffic doesn't use it.
- **ALB security group (only inbound rule):** port 80 from the service-managed security group **`CloudFront-VPCOrigins-Service-SG`**. CloudFront creates that group in the VPC when the first VPC origin there is created, and attaches it to its ENIs. Terraform finds it by name with a `data "aws_security_group"` lookup that `depends_on` the VPC origin, so on the first apply it is read once the VPC origin exists. Nothing else can reach the ALB, so there is no origin-secret header and no CloudFront prefix-list rule. **First apply:** if AWS hasn't created the group by the time the lookup runs, that rule fails; re-run `terraform apply`. **Teardown:** AWS removes the service group a while after the last VPC origin is deleted, so a `destroy` can fail on the VPC; wait and run it again.
- **Target group:** health check `GET /api/health` → 200 every 15 s, 2 healthy / 3 unhealthy, with a 30 s deregistration delay.
- **Default behaviour:** the S3 app bucket through Origin Access Control. HTTP redirects to HTTPS, responses are compressed, and the cache honours the origin's `Cache-Control` (the deploy sets `immutable` on hashed assets and `no-cache` on `index.html`).
- **SPA fallback:** a CloudFront Function (`spa_rewrite.js`) on viewer request rewrites any path without a file extension to `/index.html`, except under `/.well-known/` (the iOS `apple-app-site-association` file has no extension and must be served as itself). Tested in `server/src/__tests__/edge-functions.test.ts`.
- **Viewer host for the API:** a second CloudFront Function (`forwarded_host.js`) on the `/api/*` behaviour always overwrites `X-Forwarded-Host` with the viewer's `Host` (the origin request policy forwards every header except `Host`). The API trusts it only with `TRUST_FORWARDED_HOST=true`, which the env root writes from the `forwards_viewer_host` output. Tested in `server/src/__tests__/edge-functions.test.ts`.
  - It does not use distribution-wide custom error responses (403/404 → `/index.html` with 200). Those apply to every origin, so they would turn the API's own 403/404 JSON into the HTML shell.
  - No error responses are cached, so the stale-`index.html` concern in `docs/backend/deploy.md` does not arise.
  - Cost: $0.10 per million invocations, after 2 million free.
- **`/api/*`:** HTTPS-only for viewers, all methods, no caching, and every viewer header except Host, plus all cookies and query strings, forwarded (`Managed-AllViewerExceptHostHeader`).
- **The native app's API host (`api.<domain>`, native-app Phase 0):** needs no resource of its own. `api.<domain>` is one label under the domain, so the existing `*.<domain>` alias, the wildcard ACM certificate and the wildcard Route 53 alias records already cover it, and the native app calls `https://api.<domain>/api/...`, which the `/api/*` behaviour sends to the ALB with no caching, every viewer header (`Authorization`, `X-School`, `X-Device-Id` included) and `X-Forwarded-Host` set to `api.<domain>`. The server tells the host apart through `APP_API_HOST` (`modules/params`). The name `api` is reserved so no school can take it (`RESERVED_SUBDOMAINS`). A non-`/api/` path on this host falls to the S3 app origin like on any school host; the app never requests one.
- **Security headers** (a response headers policy on both behaviours):
  - HSTS (2 years, includeSubDomains);
  - `Content-Security-Policy: frame-ancestors 'none'`, unless the app sends its own CSP;
  - `X-Frame-Options: DENY`;
  - `X-Content-Type-Options: nosniff`;
  - `Referrer-Policy: strict-origin-when-cross-origin`;
  - in staging only, `X-Robots-Tag: noindex`.
- **Viewer TLS:** the default `*.cloudfront.net` certificate allows viewers down to TLSv1 and can't be tightened; with a custom domain, the distribution uses `TLSv1.2_2021`. There is no WAF and no access logging yet (cost); revisit both before launch.
- **Price class:** `PriceClass_200`, the cheapest class that includes the Indian edge locations.

## HTTP to the origin for now

The VPC origin uses `origin_protocol_policy = "http-only"`. Viewers get HTTPS to CloudFront, and the CloudFront → ALB hop is plain HTTP, but it runs privately inside AWS to a load balancer that is not on the internet. **Switch to HTTPS to the origin once a domain and certificate exist:**

1. Issue an ACM certificate in ap-south-1 for an origin name (e.g. `origin.<domain>`).
2. Add a 443 HTTPS listener with that certificate.
3. Set the VPC origin to `https-only`, and set the distribution origin's `domain_name` to the certificate's name, with a private DNS record → the ALB.
4. Remove the port 80 listener and its security group rule.

## Switching on a custom domain

With the shared Route 53 zone (`dns_zone_name`; staging since 3 Oct 2026), it takes one apply:

1. Set `domain_name = "<domain>"`, `attach_domain = true` and `dns_zone_name = "zocampus.in"`. The domain must be the zone itself or a name under it; a validation refuses anything else.
2. Apply. Terraform does these in order:
   - creates the ACM certificate for `<domain>` and `*.<domain>` in us-east-1, as CloudFront requires;
   - writes its validation CNAME into the zone (one record, because the apex and the wildcard share it);
   - waits for the certificate to be issued;
   - attaches both names to the distribution (SNI, `TLSv1.2_2021`, an in-place update);
   - writes A and AAAA alias records for both names.

Without `dns_zone_name`, publish the `acm_validation_records` output and the aliases at the DNS host by hand, then set `attach_domain = true`. The alias records are written only once the names are on the distribution, so a name never points at a distribution that would refuse it. The `*.cloudfront.net` name keeps working.

Test: `terraform -chdir=infra/modules/edge init -backend=false && terraform -chdir=infra/modules/edge test` (plan only, no AWS calls).

| Input                           | Default          | Notes                                                     |
| ------------------------------- | ---------------- | --------------------------------------------------------- |
| `private_subnet_ids`            | (required)       | where the internal ALB goes                               |
| `alb_security_group_id`         | (required)       | from `modules/network`; this module adds its inbound rule |
| `price_class`                   | `PriceClass_200` |                                                           |
| `noindex`                       | `false`          | `true` in staging                                         |
| `domain_name` / `attach_domain` | `null` / `false` |                                                           |
| `dns_zone_name`                 | `null`           | the shared zone to write validation and alias records in  |

Outputs: `cloudfront_domain_name`, `cloudfront_hosted_zone_id`, `aliases`, `cloudfront_distribution_id`, `cloudfront_distribution_arn`, `vpc_origin_id`, `alb_arn`, `alb_arn_suffix`, `alb_dns_name`, `target_group_arn`, `target_group_arn_suffix`, `acm_validation_records`.
