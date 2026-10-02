# School OS infrastructure (Terraform)

Staging and production on AWS in Mumbai (`ap-south-1`), with disaster-recovery copies in Hyderabad (`ap-south-2`). Everything is in India. See spec sections 4, 5, 11 and 12 (`docs/superpowers/specs/2026-10-02-backend-platform-design.md`).

```
infra/
├── bootstrap/            # once per account, LOCAL state: the state bucket + the GitHub OIDC provider
├── modules/
│   ├── network/          # VPC, 2 public + 2 private subnets, IGW, no NAT, S3 gateway endpoint, ALB/app security groups
│   ├── database/         # RDS PostgreSQL 16.15, gp3, encrypted, private, 7-day PITR, Performance Insights
│   ├── storage/          # app bucket (CloudFront/OAC), files bucket (versioned, KMS), deploy bucket
│   ├── compute/          # launch template (AL2023 ARM64, IMDSv2, SSM), ASG, user data, deploy script
│   ├── edge/             # ALB (HTTP:80 + secret origin header) and CloudFront (S3 + /api/*)
│   ├── observability/    # log groups (14 days), SNS email topic, alarms
│   ├── scheduler/        # staging: stop 21:00 IST, start 09:00 IST
│   ├── backup/           # production: weekly RDS snapshot copy to ap-south-2 (AWS Backup)
│   ├── params/           # Parameter Store /school-os/<env>/…
│   ├── email/            # SES domain identity (off until there is a domain)
│   └── ci/               # GitHub Actions deploy role (OIDC)
└── envs/
    ├── staging/          # main.tf is identical in both envs; values differ in terraform.tfvars
    └── production/
```

Each module has its own README with inputs, outputs and the reasons behind its choices.

## Tools

- Terraform ≥ 1.10 (native S3 state locking). Tested with 1.16.4.
- Providers: `hashicorp/aws ~> 6.67` (locked 6.67.0) and `hashicorp/random ~> 3.9` (locked 3.9.1). `.terraform.lock.hcl` is committed, with hashes for linux_amd64, windows_amd64 and darwin_arm64.
- AWS CLI v2 with the `zocampus` SSO profile: `aws sso login --profile zocampus`, then `export AWS_PROFILE=zocampus`.

## 1. Bootstrap (once per account)

```bash
cd infra/bootstrap
terraform init
terraform plan          # 8 to add: the state bucket (+ versioning, encryption, public-access block,
                        #   ownership, lifecycle, TLS-only policy) and the GitHub OIDC provider
terraform apply
terraform output state_bucket_name   # school-os-tfstate-<account id>
```

The state bucket is versioned (old state versions are kept 90 days), SSE-S3 encrypted, blocks all public access, denies non-TLS requests, and has `prevent_destroy`. Locking uses Terraform's S3 lockfile (`use_lockfile = true`), so there is **no DynamoDB table**.

Bootstrap's own state is local (`infra/bootstrap/terraform.tfstate`, git-ignored). Keep it safe, or move it into the new bucket afterwards: add a `backend "s3"` block with `key = "bootstrap/terraform.tfstate"` and run `terraform init -migrate-state`.

## 2. Plan and apply an environment

```bash
cd infra/envs/staging            # or infra/envs/production
terraform init -backend-config="bucket=school-os-tfstate-$(aws sts get-caller-identity --query Account --output text)"
terraform plan -out=staging.tfplan
terraform apply staging.tfplan
```

- The bucket name is passed at init time, so the account id isn't committed (`backend.tf` holds the key, the region and `use_lockfile`).
- **Production is plan-only until the user approves an apply.**
- Apply staging between 09:00 and 21:00 IST. At night the scheduler has set the ASG's `min_size` to 0, so the plan shows `min_size 0 → 1` and applying would start an instance early.
- After the first apply: **confirm the SNS subscription email** sent to `ganesh.palli@utilitarianlabs.com`, or no alarm will be delivered.
- Outputs to hand to the GitHub Actions workflows: `url`, `cloudfront_distribution_id`, `app_bucket_name`, `deploy_bucket_name`, `asg_name`, `server_release_parameter`, `deploy_role_arn`. The deploy contract is in `modules/compute/README.md`.

To plan without touching the remote backend (for example in CI, or before bootstrap exists), copy the environment and `modules/` somewhere else, add an `override.tf` with `terraform { backend "local" {} }`, then `terraform init && terraform plan`. `override.tf` is git-ignored.

## Environments

| | Staging | Production |
|---|---|---|
| VPC | 10.20.0.0/16 | 10.30.0.0/16 |
| App servers | ASG 1/1/1 × t4g.small (standard CPU credits) | ASG 2/2/4 × t4g.small across 1a/1b (unlimited credits) |
| Database | db.t4g.micro, single-AZ, 20 GB gp3 | db.t4g.small, single-AZ (Multi-AZ variable off, per the spec), 20 GB gp3 autoscaling to 100 GB |
| Deletion protection / final snapshot | off / off | on / on (RDS and ALB) |
| Office-hours schedule | on: 09:00–21:00 IST | off |
| Weekly copy to ap-south-2 | off | on (AWS Backup, kept 5 weeks) |
| Files bucket | objects expire after 30 days | Intelligent-Tiering after 90 days |
| `X-Robots-Tag: noindex` | on | off |
| Deploy role trust | `main` branch + `staging` environment | `production` environment only |

## No domain yet: what that means

- Viewers use **CloudFront's default HTTPS domain** (`https://dxxxx.cloudfront.net`), printed as the `url` output.
- **CloudFront → ALB is HTTP on port 80.** There is no certificate the ALB could present for a name CloudFront would accept. It is locked down twice: the ALB security group admits only the AWS-managed prefix list `com.amazonaws.global.cloudfront.origin-facing`, and the listener answers 403 to any request without the secret `X-Origin-Verify` header. That header's value comes from `random_password`, is stored as an SSM SecureString (`/school-os/<env>/infra/origin_secret`) and is added by CloudFront. Traffic between CloudFront and the ALB stays on AWS's network, but it is not encrypted.
- **Production should switch to HTTPS to the origin** as soon as a domain and an ACM certificate exist (see below).
- **No SES identity, ACM certificate or Route 53 zone** is created. They are wired behind variables that default to `null`.

## Switching on a domain later

1. **Certificates and email:** set these in each environment's `terraform.tfvars` and apply:
   - production: `domain_name = "<domain>"`, `ses_domain_name = "<domain>"`
   - staging: `domain_name = "staging.<domain>"`, `ses_domain_name = "staging.<domain>"`

   SES identities are per account and region, so the two environments need different names. This creates the ACM certificate (`<domain>` + `*.<domain>`, in us-east-1 for CloudFront) and the SES identity.
2. **DNS** at the registrar or DNS host: add the `acm_validation_records` and `ses_dns_records` outputs (DKIM CNAMEs, MAIL FROM MX + SPF, DMARC), plus a CNAME for `<domain>` and `*.<domain>` → the `cloudfront_domain_name` output (use ALIAS/ANAME at the apex, or Route 53 if the zone moves there).
3. Set `attach_domain = true` and apply. Terraform waits for ACM to issue the certificate, then attaches the aliases (SNI, TLS 1.2_2021).
4. **HTTPS to the origin (production):** add an ACM certificate in ap-south-1 for an origin name (e.g. `origin.<domain>`), a 443 listener with the same secret-header rule, a DNS record for the origin name → the ALB, and switch CloudFront's ALB origin to `https-only` on that name. Then drop the port 80 listener. This is a small follow-up in `modules/edge`.
5. Ask AWS to move SES out of the sandbox (a support case) before sending real email from production.

## Monthly cost estimate

Prices are ap-south-1 on-demand, looked up on 3 Oct 2026 with `aws pricing get-products --region us-east-1`, except where marked *published* (from AWS's public price pages, not re-checked through the API). Converted at ₹88 per $. A month is 730 hours; staging runs 12 hours a day, about 365 hours.

### Staging

| Resource | Basis | USD | INR |
|---|---|---:|---:|
| EC2 t4g.small × 1 | $0.0112/h × 365 h | 4.09 | 360 |
| EBS gp3 16 GB root | $0.0912/GB-mo; the instance is terminated at night, so the volume exists half the month | 0.73 | 64 |
| Public IPv4, app instance | $0.005/h × 365 h | 1.83 | 161 |
| **ALB hours** | $0.0239/h × 730 h (an ALB can't be stopped) | **17.45** | **1,536** |
| ALB LCUs | ~0.1 LCU average × $0.008/LCU-h | 0.58 | 51 |
| **Public IPv4, ALB** (2 AZs = 2 addresses) | $0.005/h × 2 × 730 h | **7.30** | **642** |
| RDS db.t4g.micro single-AZ | $0.021/h × 365 h | 7.67 | 675 |
| RDS gp3 20 GB | $0.131/GB-mo, billed while stopped too | 2.62 | 231 |
| RDS backup storage | free up to the allocated 20 GB | 0.00 | 0 |
| Performance Insights | 7-day retention is free | 0.00 | 0 |
| Secrets Manager (RDS master password) | $0.40/secret | 0.40 | 35 |
| CloudWatch alarms | 10 alarm metrics × $0.10 | 1.00 | 88 |
| CloudWatch agent metrics | ~3 custom metrics × $0.30, half the month | 0.45 | 40 |
| CloudWatch Logs | ~0.5 GB × $0.67 ingest + $0.03 storage | 0.35 | 31 |
| S3 (app, files, deploy) | ~3 GB × $0.025 + requests | 0.10 | 9 |
| CloudFront | inside the always-free 1 TB and 10M requests a month | 0.00 | 0 |
| CloudFront Functions, EventBridge Scheduler, SSM Parameter Store, SNS email, KMS (AWS-managed keys), S3 gateway endpoint | free tiers, or no charge | 0.00 | 0 |
| **Total** | | **44.56** | **₹3,921** |

### Production

| Resource | Basis | USD | INR |
|---|---|---:|---:|
| EC2 t4g.small × 2 | $0.0112/h × 2 × 730 h | 16.35 | 1,439 |
| EBS gp3 16 GB × 2 | $0.0912/GB-mo | 2.92 | 257 |
| Public IPv4, app instances × 2 | $0.005/h × 2 × 730 h | 7.30 | 642 |
| **ALB hours** | $0.0239/h × 730 h | **17.45** | **1,536** |
| ALB LCUs | ~0.5 LCU average × $0.008/LCU-h (assumption) | 2.92 | 257 |
| **Public IPv4, ALB** (2 addresses) | $0.005/h × 2 × 730 h | **7.30** | **642** |
| RDS db.t4g.small single-AZ | $0.042/h × 730 h | 30.66 | 2,698 |
| RDS gp3 20 GB | $0.131/GB-mo (autoscaling adds $0.131 per extra GB) | 2.62 | 231 |
| RDS backup storage | free up to the allocated storage | 0.00 | 0 |
| Performance Insights | free tier | 0.00 | 0 |
| Secrets Manager | $0.40/secret | 0.40 | 35 |
| AWS Backup to ap-south-2 | assumes a 5 GB database and a full copy every week (worst case): transfer 5 GB × 4.33 × $0.086 + 5 copies × 5 GB × $0.095 in Hyderabad + the 2-day Mumbai copy | 4.27 | 376 |
| CloudWatch alarms | 11 alarm metrics × $0.10 | 1.10 | 97 |
| CloudWatch agent metrics | ~3 × $0.30 | 0.90 | 79 |
| CloudWatch Logs | ~2 GB × $0.67 + storage | 1.40 | 123 |
| S3 | ~20 GB of files × $0.025 + app + deploy + requests | 0.75 | 66 |
| CloudFront | data under the free 1 TB; ~15M requests a month, of which 5M are over the free 10M, at the *published* India HTTPS rate of $0.012 per 10,000 (assumption) | 6.00 | 528 |
| Free items, as in staging | | 0.00 | 0 |
| **Total** | | **102.34** | **₹9,006** |

**Both environments: about $146.90 a month, ₹12,927.**

### Things to flag

1. **The total is about ₹1,400 above the PRD envelope** (₹8,400–11,500 a month for production + staging). The main reasons are below.
2. **The ALB is the biggest fixed cost in staging** ($17.45, 39% of staging), and it runs 24 hours because an ALB can't be stopped.
3. **Public IPv4 charges add $23.73 a month across both environments** (₹2,088). The two ALBs alone account for $14.60 (₹1,285), because an internet-facing ALB holds one public address per AZ.
   - **Cheapest fix to consider: CloudFront VPC origins.** CloudFront can reach an *internal* ALB in private subnets, at no extra CloudFront charge. That removes the ALB's public IPs, the HTTP-on-the-internet hop and the need for the prefix list and secret header. It brings the total to about ₹11,640, close to the envelope. Not built here because the brief specified the public-ALB design; it is a user decision. It also needs checking that VPC origins are offered in ap-south-1.
4. **App servers keep their public IPv4** ($3.65 each per month) because there is no NAT gateway. It is the cheapest safe way to reach SSM, CloudWatch, the package repos and, later, the SMS, WhatsApp and payment providers. A NAT gateway would cost $40.88 a month plus $0.056/GB. Six interface VPC endpoints in 2 AZs would cost about $114 a month and still wouldn't reach third parties. Inbound traffic is blocked by the security group (ALB only). Details are in `modules/compute/README.md`.
5. **Secrets Manager:** $0.40 per environment, chosen to keep the RDS master password out of Terraform state (see `modules/database/README.md`).
6. **CloudFront** is free at staging volumes. In production the request charge depends on API call volume (each API call is a CloudFront request); the 10M free requests are shared across the account.
7. **The CloudWatch free tier** (10 alarm metrics, 10 custom metrics and 5 GB of logs per account) is not deducted above; it saves about $4 a month in practice.
8. **Bigger savings for later:** a 1-year Compute Savings Plan and an RDS reserved instance for production cut EC2 and RDS by roughly 30–40% (*published* ranges; not priced here). Multi-AZ RDS, if switched on, doubles the RDS instance line ($0.084/h → $61.32).
9. **t4g "unlimited" credits in production** can add surplus-CPU charges if the servers stay above their 20% baseline. Staging uses "standard" credits, which throttle instead.
