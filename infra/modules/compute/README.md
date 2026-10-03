# compute

The API servers: a launch template and an Auto Scaling group behind the internal load balancer's target group.

- **Image: pinned.** `ami_id` in each environment's `terraform.tfvars` holds the image (currently `ami-0cf36b0c962e50fd7`, `al2023-ami-2023.12.20260930.0-kernel-6.18-arm64`), so a plan never changes it by surprise. Following AWS's latest image through the public SSM parameter `/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64` is an explicit opt-in (`use_latest_ami = true`). How to roll a new image is described below.
- **Instance:** `t4g.small` by default. IMDSv2 is required (hop limit 1), there is no SSH key (use SSM Session Manager), the root volume is 16 GB of encrypted gp3, monitoring is basic, and it has a public IPv4 address (see below).
- **Instance role:** `AmazonSSMManagedInstanceCore` (Session Manager), `CloudWatchAgentServerPolicy`, plus an inline policy that grants:
  - reading `/school-os/<env>/*` in Parameter Store;
  - **`s3:GetObject` on `server/*` in the deploy bucket**;
  - reading and writing objects in the files bucket (with `files_documents_only`, Prompt 9: only `s3:GetObject` + `s3:PutObject` on `schools/*`, no delete or listing);
  - **`rds-db:connect` for the `app_user` database user only** (`db_connect_arns`, `arn:aws:rds-db:<region>:<account>:dbuser:<DbiResourceId>/app_user`), so the API signs in to Postgres with IAM tokens; `platform_app` is added when the server uses it (Prompt 7). The variable refuses any other user, and a test checks `migrator` never appears;
  - nothing else: **no access to the RDS master-password secret, and no migrator rights**. Migrations run from the deploy workflow through an SSM tunnel (below).
  - Within the deploy bucket, `s3:ListBucket` is granted only with the condition `s3:prefix = "server/current"`, so the boot script can ask whether that one key exists.
- **User data:**
  - installs `nodejs22` and `amazon-cloudwatch-agent` from the AL2023 repositories;
  - creates the `schoolos` system user and a hardened systemd unit, `school-os.service`;
  - starts the CloudWatch agent (its config is the SSM parameter `AmazonCloudWatch-school-os-<env>`);
  - runs `/opt/school-os/bin/boot-release.sh` once.
- **ASG:** ELB health checks (`/api/health` on the target group) with a 300 s grace period. Instance refresh is rolling and launch-before-terminate: `refresh_min_healthy` 100 and `refresh_max_healthy` 200 in both environments. **No `ignore_changes`:** production's desired capacity is managed by Terraform, and nothing else changes it. In staging `desired_capacity` is `null` (not managed), and the office-hours scheduled actions own it (`modules/scheduler`), so a plan at any hour shows no drift.

## How an instance boots a release

This is the release contract in `docs/backend/deploy.md`:

1. Ask whether `s3://<deploy bucket>/server/current` exists, with `list-objects-v2 --prefix server/current` (the only listing the role may make), counting only an exact key match (`length(Contents[?Key=='server/current'])`).
   - **A successful listing with no key** means nothing has been deployed yet. The instance runs a **placeholder** that answers `/api/health` with `{"status":"ok","release":"placeholder"}` and everything else with 503, so the first instances are healthy and the ASG doesn't churn.
   - **Any error** (access denied, network, throttling) is retried 5 times and then fails the boot. An instance never sits healthy on the placeholder while a release may exist.
   - Otherwise it reads the sha, which must be 40 lowercase hex characters; anything else fails the boot.
2. Download `server/server-<sha>.tgz` and extract it to `/opt/school-os/releases/<sha>`. The archive is flat, produced by `scripts/deploy/package-server.sh`: `package.json` (`"type": "module"`), `dist/index.js` and its map, production `node_modules/` built on linux/arm64, and `REVISION`. The script checks that `dist/index.js` and `package.json` exist and that `REVISION` matches the sha.
3. Write `/etc/school-os/env` (mode 0600) from Parameter Store `/school-os/<env>/app/*`, plus `RELEASE_SHA=<sha>` (or `placeholder`). `/api/health` must report it as `release`: the Prompt 3 contract, checked by `scripts/deploy/smoke.sh`.
4. Point `/opt/school-os/current` at the release and restart `school-os.service`, which runs `node --enable-source-maps /opt/school-os/current/dist/index.js` as `schoolos`.
5. Wait up to 120 s for `GET /api/health` on the app port. If it never answers, the load balancer's health check fails too and the ASG replaces the instance.

Instances read `server/current` **only at boot**. A deploy writes `server/current` and then starts an ASG instance refresh (`scripts/deploy/instance-refresh.sh` from GitHub Actions). Nothing polls it, and deploys do not use SSM Run Command. A rollback points `server/current` at an older sha and refreshes again.

Logs: `/var/log/school-os/app.log` goes to CloudWatch `/school-os/<env>/app`; the release and bootstrap logs go to `/school-os/<env>/system`.

## Instance refresh settings

|                      | Staging                                                   | Production |
| -------------------- | --------------------------------------------------------- | ---------- |
| min / desired / max  | 0 / (schedule: 1 from 09:00 to 21:00 IST, else 0) / **2** | 2 / 2 / 4  |
| MinHealthyPercentage | 100                                                       | 100        |
| MaxHealthyPercentage | 200                                                       | 200        |

- **Launch before terminate in both environments.** The replacements must pass the health check before the old instances terminate, so capacity never drops.
- **Staging's max size is 2** to leave room for the one extra instance during a refresh. Without that headroom, the only refresh that would work is `MinHealthyPercentage` 0, which is terminate-then-launch: a 3–5 minute outage on every deploy, right before the end-to-end tests run.
- **Production uses 100/200, not 50/200.** AWS requires `MaxHealthyPercentage - MinHealthyPercentage <= 100`. 100/200 is also the safer valid choice: both replacements come up before the old pair goes. 50/150 would also be valid.
- The same numbers are passed by the GitHub workflows (`deploy-staging.yml`, `promote-production.yml` → `deploy.yml` → `instance-refresh.sh`), and live in `terraform.tfvars` as `refresh_{min,max}_healthy_percentage`. Keep them in sync.

## Why the app servers have public IPs (and no NAT or VPC endpoints)

The servers need outbound HTTPS to reach SSM Session Manager, CloudWatch, Parameter Store and the package repos, and later SES, SMS, WhatsApp and the payment gateways. Monthly options per environment in ap-south-1:

| Option                                                                                    | Cost                                                                     | Notes                                                                                                                           |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| **Public IPv4 per instance (chosen)**                                                     | $3.65 per instance ($0.005/h)                                            | Inbound traffic is blocked by the security group (internal ALB only). Staging: 1 × 12 h/day = $1.83. Production: 2 = $7.30.     |
| NAT gateway                                                                               | $40.88 ($0.056/h) + $0.056/GB processed                                  | Excluded by the spec.                                                                                                           |
| Interface VPC endpoints (ssm, ssmmessages, ec2messages, logs, monitoring, secretsmanager) | $9.49 per endpoint per AZ ($0.013/h), so ~$114 for 6 × 2 AZs, + $0.01/GB | Still no route to third-party providers.                                                                                        |
| IPv6-only egress (egress-only IGW, free)                                                  | $0                                                                       | Not every AWS endpoint, and not every Indian SMS, WhatsApp or payment provider, is reachable over IPv6. Worth revisiting later. |

The free S3 gateway endpoint (in `modules/network`) carries traffic to the artifacts, the files bucket and the Amazon Linux repos.

## Rolling a new AMI (deliberately)

1. Look up the newest image (read-only):
   `aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --region ap-south-1`.
2. Put it in `ami_id` in `infra/envs/staging/terraform.tfvars` and apply. The plan shows a new launch-template version, and Terraform starts a launch-before-terminate instance refresh. Check staging.
3. Do the same for production, inside the deploy window.

AL2023 publishes security updates as new images, so roll about monthly, and at once for a critical CVE.

## Database sign-in and migrations

- **The API signs in as `app_user` with RDS IAM tokens** (`DB_AUTH=iam` and the `DB_*` parameters from `modules/params`): no database password exists. Tokens are signed on the instance with the instance role's credentials and checked by RDS against `rds-db:connect`. TLS is verified (chain and host name) against the RDS CA bundle the release ships at `certs/rds-global-bundle.pem`.
- **The app servers never run migrations and hold no migration rights.** The deploy workflow runs the release's `dist/migrate.js` on its own runner as `migrator`, through an SSM port-forwarding session that passes through one app server to the database (`scripts/deploy/migrate-remote.sh`, with the Session document from `modules/database`). The instance only relays TLS-encrypted bytes. A compromised app server therefore has `app_user`'s rights (always under row-level security), never DDL.
- The instance role still has **no** access to the RDS master-password secret. The one migration that needs the master user (the first, which creates the roles) is run by an operator: `docs/backend/deploy.md`, "The first migration".
