# School OS infrastructure (Terraform)

Staging and production run on AWS in Mumbai (`ap-south-1`), with disaster-recovery copies in Hyderabad (`ap-south-2`). Everything stays in India. Background: spec sections 4, 5, 11 and 12 (`docs/superpowers/specs/2026-10-02-backend-platform-design.md`). The deploy pipeline that uses this infrastructure is described in `docs/backend/deploy.md`.

```
infra/
├── bootstrap/            # once per account, LOCAL state: the state bucket + the GitHub OIDC provider
├── blackout-dates.txt    # production deploy blackout dates (read by the promote workflow)
├── modules/
│   ├── network/          # VPC, 2 public + 2 private subnets, IGW, no NAT, S3 gateway endpoint, ALB/app security groups
│   ├── database/         # RDS PostgreSQL 16.15, gp3, encrypted, private, 7-day PITR, Performance Insights
│   ├── storage/          # app bucket (CloudFront/OAC), files bucket (versioned, KMS), deploy bucket (releases)
│   ├── compute/          # launch template (AL2023 ARM64, IMDSv2, SSM), ASG, user data that boots server/current
│   ├── edge/             # INTERNAL ALB + CloudFront VPC origin, CloudFront (S3 + /api/*)
│   ├── observability/    # log groups (14 days), SNS email topic, alarms
│   ├── scheduler/        # staging: stop 21:00 IST, start 09:00 IST
│   ├── backup/           # production: weekly RDS snapshot copy to ap-south-2 (AWS Backup)
│   ├── params/           # Parameter Store /school-os/<env>/…
│   ├── email/            # SES domain identity (off until there is a domain)
│   └── github-oidc/      # the GitHub OIDC provider (bootstrap) and one deploy role per environment (has terraform tests)
└── envs/
    ├── shared-dns/       # the Route 53 public zone for zocampus.in, shared by every environment (own state key)
    ├── staging/          # main.tf is identical in both envs; values differ in terraform.tfvars
    └── production/
```

Each module has a README with its inputs, outputs and reasoning.

## Tools

- Terraform ≥ 1.11, for native S3 state locking. Tested with 1.16.4.
- Provider: `hashicorp/aws ~> 6.67` (locked at 6.67.0). `.terraform.lock.hcl` is committed for each root, with hashes for linux_amd64, windows_amd64 and darwin_arm64.
- AWS CLI v2 with the `zocampus` SSO profile: `aws sso login --profile zocampus`, then `export AWS_PROFILE=zocampus`.

## 1. Bootstrap (once per account)

```bash
cd infra/bootstrap
terraform init
terraform plan          # 8 to add: the state bucket (+ versioning, encryption, public-access block, ownership,
                        #   lifecycle, TLS-only policy) and the GitHub OIDC provider (module github_oidc)
terraform apply
terraform output state_bucket_name   # school-os-tfstate-<account id>
```

- The state bucket is versioned (old state versions are kept 90 days), encrypted with SSE-S3, blocks all public access, denies requests that don't use TLS, and has `prevent_destroy`.
- Locking uses Terraform's S3 lockfile (`use_lockfile = true`), so there is **no DynamoDB table**.
- **Applied 3 Oct 2026.** Bootstrap's state was migrated into the bucket it created (`bootstrap/terraform.tfstate`, see `infra/bootstrap/backend.tf`). From now on run `terraform init -backend-config="bucket=school-os-tfstate-<account id>"` in `infra/bootstrap`; a fresh plan shows no changes.

## 2. Plan and apply an environment

```bash
cd infra/envs/staging            # or infra/envs/production
terraform init -backend-config="bucket=school-os-tfstate-$(aws sts get-caller-identity --query Account --output text)"
terraform plan -out=staging.tfplan
terraform apply staging.tfplan
```

- The bucket name is passed at init time, so the account id isn't committed. `backend.tf` holds the key, the region and `use_lockfile`.
- **Production is plan-only until the user approves an apply.**
- **Staging can be applied at any hour.**
  - The office-hours scheduled actions change only the ASG's desired capacity, which Terraform doesn't manage in staging, so nothing drifts at night.
  - The first apply creates the group with no instances. The first one starts at the next 09:00 IST.
- **The first apply takes a while, and may need a second apply.**
  - The CloudFront VPC origin takes several minutes to deploy. Only once it exists does CloudFront create the service-managed `CloudFront-VPCOrigins-Service-SG` security group, which the ALB's inbound rule looks up.
  - If the lookup runs before AWS has created the group, the first apply fails at that rule. Re-run `terraform apply`: everything else is already in place.
- **Teardown (staging only; production has deletion protection).**
  - `terraform destroy` removes the VPC origin. AWS deletes its service security group only some time later, so the VPC deletion can fail with a dependency error.
  - Wait a few minutes and run `terraform destroy` again.
  - The state bucket and the bootstrap resources are never destroyed this way.
- After the first apply, **confirm the SNS subscription email** sent to `ganesh.palli@utilitarianlabs.com`. Until it is confirmed, no alarm is delivered.
- **GitHub environment variables** (see `docs/backend/deploy.md`) come from `terraform output`:

  | Output                             | GitHub variable              |
  | ---------------------------------- | ---------------------------- |
  | `deploy_role_arn`                  | `AWS_DEPLOY_ROLE_ARN`        |
  | `app_bucket`                       | `APP_BUCKET`                 |
  | `deploy_bucket`                    | `DEPLOY_BUCKET`              |
  | `asg_name`                         | `ASG_NAME`                   |
  | `cloudfront_distribution_id`       | `CLOUDFRONT_DISTRIBUTION_ID` |
  | `cloudfront_domain`                | `CLOUDFRONT_DOMAIN`          |
  | `promote_from_bucket` (production) | `PROMOTE_FROM_BUCKET`        |

  **Create both GitHub environments first, restricted to `main`**, and give staging no variables until Prompt 3 (`docs/backend/deploy.md`). An environment that GitHub auto-creates has no protection rules.

To plan without touching the remote backend (in CI, or before bootstrap exists):

1. Copy the environment and `modules/` somewhere else.
2. Add an `override.tf` containing `terraform { backend "local" {} }` (git-ignored).
3. Run `terraform init && terraform plan`.

## The release contract (summary)

Full detail is in `docs/backend/deploy.md` and `modules/compute/README.md`.

- **Artifacts:** `s3://<deploy bucket>/server/server-<sha>.tgz`, a flat archive containing `package.json`, `dist/`, `certs/rds-global-bundle.pem` (the RDS CA bundle), production `node_modules/` (pure JavaScript; packaging fails on a native addon) and `REVISION`.
- **Live pointer:** `server/current` (one sha). `server/history` and `server/verified` are maintained by the workflow.
- **Instances** read `server/current` **only at boot**, extract the archive and run `node dist/index.js` with `RELEASE_SHA` in the environment.
  - They first check that `server/current` exists with a listing; the role may list only that key. When there is no `server/current` yet, they run a placeholder that answers `/api/health` with `"release":"placeholder"`.
  - Any error fails the boot.
- **Verification:** a deploy is marked verified only when `/api/health` through CloudFront reports `"release": <the deployed sha>`. That is the Prompt 3 contract, and `/api/health` must not depend on the database.
- **Promotion** copies the exact archives staging verified. The production role has read-only access to staging's `server/server-*.tgz` and `app/app-*.tgz`; nothing is rebuilt.
- **Failure:** a failed or cancelled rollout points `server/current` back at the previous release _before_ cancelling the refresh. Production then refreshes back onto that release automatically.
- **Rollout:** an ASG instance refresh, launch before terminate. MinHealthyPercentage is 100 and MaxHealthyPercentage is 200 in both environments; staging's max size is 2 to leave room for this. AWS doesn't allow 50/200, because max − min must be ≤ 100.
- **No SSM release pointer, and deploys do not use SSM Run Command.** In the deploy bucket, the instance role can only `s3:GetObject` on `server/*` and list `server/current`. Session Manager and Run Command stay available, through `AmazonSSMManagedInstanceCore`, for operators; the migrate step uses Session Manager port forwarding (below).

## Environments

|                                      | Staging                                                                                                    | Production                                                                                                |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| VPC                                  | 10.20.0.0/16                                                                                               | 10.30.0.0/16                                                                                              |
| App servers                          | ASG min 0 / max 2 × t4g.small; desired 1 from 09:00 to 21:00 IST (schedule), else 0 (standard CPU credits) | ASG 2/2/4 × t4g.small across 1a/1b (unlimited credits)                                                    |
| AMI                                  | pinned `ami-0cf36b0c962e50fd7` (AL2023 2026-09-30 arm64)                                                   | pinned, same                                                                                              |
| Instance refresh                     | 100% min / 200% max healthy                                                                                | 100% / 200%                                                                                               |
| Database                             | db.t4g.micro, single-AZ, 20 GB gp3                                                                         | db.t4g.small, single-AZ (the Multi-AZ variable is off, per the spec), 20 GB gp3, autoscaling to 100 GB    |
| Deletion protection / final snapshot | off / off                                                                                                  | on / on (RDS and ALB)                                                                                     |
| Office-hours schedule                | on: 09:00–21:00 IST                                                                                        | off                                                                                                       |
| Weekly copy to ap-south-2            | off                                                                                                        | on (AWS Backup, kept 5 weeks)                                                                             |
| Files bucket                         | objects expire after 30 days                                                                               | Intelligent-Tiering after 90 days                                                                         |
| `X-Robots-Tag: noindex`              | on                                                                                                         | off                                                                                                       |
| Deploy role                          | `school-os-staging-github-deploy`, trusted only by `repo:insync360/zocampus:environment:staging`           | `school-os-production-github-deploy`, `…:environment:production`; read-only on staging's release archives |

## Edge: CloudFront VPC origin and an internal ALB

- Viewers use **CloudFront's default HTTPS domain** (`https://dxxxx.cloudfront.net`, shown in the `url` and `cloudfront_domain` outputs).
- `/api/*` reaches the API through a **CloudFront VPC origin** pointing at an **internal ALB in the private subnets**:
  - the ALB has no public IP and no internet route;
  - its security group admits only CloudFront's service-managed `CloudFront-VPCOrigins-Service-SG`;
  - so there is no origin-secret header and no public prefix-list rule.
- **CloudFront → ALB is HTTP on port 80**, privately inside AWS. **Switch to HTTPS to the origin** once a domain and certificate exist (steps in `modules/edge/README.md`).
- **Not created yet:** an SES identity and an ACM certificate. They are wired behind variables that default to `null`. The Route 53 zone exists, in its own root (`envs/shared-dns`, below).

## Rolling a new AMI

The AMI is pinned (`ami_id` in each `terraform.tfvars`), so a plan never swaps the image by surprise. To roll one:

1. Look up the newest image (read-only): `aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --region ap-south-1`.
2. Set `ami_id` in staging's tfvars and apply. Terraform starts a launch-before-terminate instance refresh. Check staging.
3. Do the same for production, inside the deploy window.

Roll about monthly, and at once for critical CVEs. `use_latest_ami = true` is an explicit opt-in to follow the latest image instead.

## Security notes, and what to revisit before launch

- **Database sign-in: IAM tokens, no passwords.** RDS has IAM database authentication on. The API signs in as `app_user` with tokens signed by the instance role (`rds-db:connect` on `dbuser:<DbiResourceId>/app_user`, nothing else); `/school-os/<env>/app/DB_*` say where (`DB_AUTH=iam`; the old password-less `DATABASE_URL` stays one release cycle for the switch, and the IAM build ignores it).
- **TLS to the database is verified:** the release ships the RDS global CA bundle (`server/certs/`), and the server checks the chain and the host name (libpq's `verify-full`).
- **No master password and no migration rights on the app servers.** The instance role cannot read the RDS master-password secret or sign in as `migrator`. **Migrations run from the deploy workflow** (`scripts/deploy/migrate-remote.sh`): the runner opens an SSM port-forwarding session through one app server, with a Session document that can only reach the database (`modules/database`), and runs the release's `dist/migrate.js` as `migrator` with an IAM token from the deploy role. TLS is end to end, so the instance relays encrypted bytes only. The deploy role gets `rds-db:connect` for `migrator`, `ssm:StartSession` with that document on this environment's app servers, and read access to three parameters (`modules/github-oidc`). The first migration, which creates the database roles, is run once by an operator as the master user (`docs/backend/deploy.md`, "The first migration").
- **`/api/health` must not depend on the database (Prompt 3).** The load balancer uses it to decide whether instances live. A slow or stopped database must not make the ASG replace healthy servers, and staging's database is stopped at night.
- **CloudFront's default `*.cloudfront.net` certificate** allows viewers down to TLSv1, and the minimum can't be raised without a custom certificate. With a domain, the distribution uses `TLSv1.2_2021`.
- **No AWS WAF yet, and no CloudFront or ALB access logging** (both cost money). Revisit before the first school goes live, together with the external security test (VAPT).
- **Service roles** (backup, flow logs, scheduler) trust their service only when `aws:SourceAccount` is this account.
- **GitHub OIDC.** Both GitHub environments must exist before any workflow runs, restricted to `main`. The roles can additionally be pinned to `deploy.yml@refs/heads/main` (`github_subject_mode = "workflow_ref"`), after the one-time `gh api` call described in `docs/backend/deploy.md`. That call is the user's to run.

## Shared DNS: the zocampus.in zone

The product domain, `zocampus.in`, is registered at GoDaddy; its DNS is served by a Route 53 public hosted zone (about $0.50 a month) in `infra/envs/shared-dns`.

- **Its own root and state key** (`envs/shared-dns/terraform.tfstate`), not inside staging or production: both environments add records to it, and destroying an environment must never take the domain with it. A re-created zone gets four new nameservers, which means another change at GoDaddy and another propagation wait. The zone also has `prevent_destroy`.
- **The only record Terraform puts there now is a CAA record** at the apex: only Amazon (`amazon.com`, `amazontrust.com`, i.e. ACM) may issue certificates for the domain and its subdomains, wildcards included. Route 53 adds the zone's own NS and SOA records.
- **The environments find the zone by name**, with `data "aws_route53_zone" { name = "zocampus.in", private_zone = false }`; there is no SSM parameter or remote-state link between the roots.
- Outputs: `zone_id` and `name_servers`. Test: `terraform -chdir=infra/envs/shared-dns init -backend=false && terraform -chdir=infra/envs/shared-dns test` (plan only, no AWS calls).

```bash
cd infra/envs/shared-dns
terraform init -backend-config="bucket=school-os-tfstate-$(aws sts get-caller-identity --query Account --output text)"
terraform plan                    # first time: 2 to add (the zone and the CAA record)
terraform apply
terraform output name_servers
```

**Applied 3 Oct 2026.** Zone `Z038277367HXAF2ECN4V`, nameservers:

```
ns-1255.awsdns-28.org
ns-1894.awsdns-44.co.uk
ns-373.awsdns-46.com
ns-819.awsdns-38.net
```

**One-time step at GoDaddy (the user's to do).** Sign in to GoDaddy, open **My Products > zocampus.in > DNS > Nameservers > Change nameservers**, choose **"I'll use my own nameservers"**, enter the four names above (no trailing dot), and save. GoDaddy's own DNS records stop being served once the change goes through. The delegation usually takes effect within an hour, and can take up to 48 hours. Check it with `nslookup -type=NS zocampus.in 8.8.8.8` (or `dig NS zocampus.in +short`): it should list the four `awsdns` names. Until it does, ACM DNS validation and SES verification for `zocampus.in` cannot succeed.

## Switching on a domain later

1. **Certificates and email.** Set these in each environment's `terraform.tfvars` and apply. This creates the ACM certificate (`<domain>` + `*.<domain>`, in us-east-1) and the SES identity.
   - production: `domain_name = "<domain>"` and `ses_domain_name = "<domain>"`;
   - staging: `domain_name = "staging.<domain>"` and `ses_domain_name = "staging.<domain>"`. SES identities are per account and region, so the two environments need different names.
2. **DNS**, in the `zocampus.in` zone (`envs/shared-dns`). Add the `acm_validation_records` and `ses_dns_records` outputs (DKIM CNAMEs, the MAIL FROM MX and SPF records, DMARC), plus `<domain>` / `*.<domain>` → `cloudfront_domain_name`.
3. Set `attach_domain = true` and apply.
4. Switch the origin to HTTPS (`modules/edge/README.md`).
5. Ask AWS to move SES out of the sandbox before production sends real email.

## Monthly cost estimate

- **Prices:** ap-south-1 on-demand, looked up on 3 Oct 2026 with `aws pricing get-products --region us-east-1`. Items marked _published_ come from AWS's public pricing pages and were not re-checked through the API.
- **Conversion:** ₹88 per $.
- **Hours:** 730 a month; staging runs 12 h a day, about 365 h.
- **CloudFront VPC origins** have no additional charge (_published_), and CloudFront's fetches from AWS origins carry no data-transfer charge.

### Staging: $37.46 a month (₹3,296)

| Resource                                                                                                                                                  | Basis                                                                  |       USD |        INR |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------: | ---------: |
| EC2 t4g.small × 1                                                                                                                                         | $0.0112/h × 365 h                                                      |      4.09 |        360 |
| EBS gp3 16 GB root                                                                                                                                        | $0.0912/GB-mo; the instance is terminated at night                     |      0.73 |         64 |
| Public IPv4, app instance                                                                                                                                 | $0.005/h × 365 h                                                       |      1.83 |        161 |
| **ALB hours** (internal, still billed 24 h)                                                                                                               | $0.0239/h × 730 h                                                      | **17.45** |  **1,536** |
| ALB LCUs                                                                                                                                                  | ~0.1 LCU × $0.008/LCU-h                                                |      0.58 |         51 |
| RDS db.t4g.micro single-AZ                                                                                                                                | $0.021/h × 365 h                                                       |      7.67 |        675 |
| RDS gp3 20 GB                                                                                                                                             | $0.131/GB-mo, billed while stopped                                     |      2.62 |        231 |
| RDS backup storage, Performance Insights (7 days)                                                                                                         | free tiers                                                             |      0.00 |          0 |
| Secrets Manager (RDS master password)                                                                                                                     | $0.40/secret                                                           |      0.40 |         35 |
| CloudWatch alarms                                                                                                                                         | 12 alarm metrics × $0.10 (incl. the office-hours schedule-error alarm) |      1.20 |        106 |
| CloudWatch agent metrics                                                                                                                                  | ~3 × $0.30, half the month                                             |      0.45 |         40 |
| CloudWatch Logs                                                                                                                                           | ~0.5 GB × $0.67 + storage                                              |      0.35 |         31 |
| S3 (app, files, deploy)                                                                                                                                   | ~3 GB + requests                                                       |      0.10 |          9 |
| CloudFront (incl. the VPC origin), CloudFront Functions, EventBridge Scheduler, SSM Parameter Store, SNS email, KMS AWS-managed keys, S3 gateway endpoint | free tiers, or no charge                                               |      0.00 |          0 |
| The second instance during a deploy (max size 2)                                                                                                          | a few minutes per deploy                                               |     ~0.00 |         ~0 |
| **Total**                                                                                                                                                 |                                                                        | **37.46** | **₹3,296** |

### Production: $95.04 a month (₹8,364)

| Resource                                 | Basis                                                                                                                                        |       USD |        INR |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------: | ---------: |
| EC2 t4g.small × 2                        | $0.0112/h × 2 × 730 h                                                                                                                        |     16.35 |      1,439 |
| EBS gp3 16 GB × 2                        | $0.0912/GB-mo                                                                                                                                |      2.92 |        257 |
| Public IPv4, app instances × 2           | $0.005/h × 2 × 730 h                                                                                                                         |      7.30 |        642 |
| **ALB hours**                            | $0.0239/h × 730 h                                                                                                                            | **17.45** |  **1,536** |
| ALB LCUs                                 | ~0.5 LCU × $0.008/LCU-h (assumption)                                                                                                         |      2.92 |        257 |
| RDS db.t4g.small single-AZ               | $0.042/h × 730 h                                                                                                                             |     30.66 |      2,698 |
| RDS gp3 20 GB                            | $0.131/GB-mo (+$0.131 per autoscaled GB)                                                                                                     |      2.62 |        231 |
| RDS backup storage, Performance Insights | free tiers                                                                                                                                   |      0.00 |          0 |
| Secrets Manager                          | $0.40/secret                                                                                                                                 |      0.40 |         35 |
| AWS Backup to ap-south-2                 | 5 GB database, worst case of a full copy weekly: 5 GB × 4.33 × $0.086 transfer + 5 copies × 5 GB × $0.095 + the 2-day Mumbai copy            |      4.27 |        376 |
| CloudWatch alarms                        | 11 alarm metrics × $0.10                                                                                                                     |      1.10 |         97 |
| CloudWatch agent metrics                 | ~3 × $0.30                                                                                                                                   |      0.90 |         79 |
| CloudWatch Logs                          | ~2 GB × $0.67 + storage                                                                                                                      |      1.40 |        123 |
| S3                                       | ~20 GB of files + app + deploy + requests                                                                                                    |      0.75 |         66 |
| CloudFront                               | data under the free 1 TB; ~15M requests a month, 5M over the free 10M, at the _published_ India HTTPS rate of $0.012 per 10,000 (assumption) |      6.00 |        528 |
| Free items, as in staging                |                                                                                                                                              |      0.00 |          0 |
| **Total**                                |                                                                                                                                              | **95.04** | **₹8,364** |

**Both environments: $132.50 a month, ₹11,660.** The CloudWatch always-free tier (10 alarm metrics, 10 custom metrics and 5 GB of logs per account), which is not deducted above, takes off about $4. That brings it to roughly **₹11,310**, inside the PRD envelope of ₹8,400–11,500. The margin is thin.

### Things to flag

1. **The ALB is the largest fixed cost in staging** ($17.45, 47% of staging). It runs 24 hours a day, because an ALB can't be stopped.
2. **Moving to VPC origins saved $14.60 a month** (₹1,285): the internal ALBs have no public IPv4 addresses. Public IPv4 now costs only the app instances: $1.83 in staging and $7.30 in production.
3. **App servers keep their public IPv4** because there is no NAT gateway. It is the cheapest safe way out to AWS APIs, package repos and third-party providers. A NAT gateway would cost $40.88 a month plus data; six interface endpoints in 2 AZs would cost about $114 a month. Inbound is blocked by the security group. See `modules/compute/README.md`.
4. **Secrets Manager** costs $0.40 per environment. It keeps the RDS master password out of Terraform state.
5. **CloudFront** is free at staging volumes. In production the request charge scales with API calls, and the 10M free requests are shared across the account.
6. **Further savings:** a 1-year Compute Savings Plan and an RDS reserved instance for production cut EC2 and RDS by roughly 30–40% (_published_ ranges, not priced here). **Multi-AZ RDS**, if switched on, doubles the RDS instance line, from $30.66 to $61.32.
7. **t4g "unlimited" CPU credits** in production can add surplus-CPU charges if the servers stay above their 20% baseline. Staging uses "standard" credits, which throttle instead.
