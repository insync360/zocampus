# compute

The API servers: a launch template and an Auto Scaling group behind the load balancer's target group.

- **Image:** Amazon Linux 2023 ARM64, read from the public SSM parameter `/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64`. A new AMI appears in `terraform plan` as a new launch-template version; applying it triggers a rolling instance refresh.
- **Instance:** `t4g.small` by default, IMDSv2 required (hop limit 1), no SSH key (use SSM Session Manager), 16 GB encrypted gp3 root volume, basic monitoring, a public IPv4 address (see below).
- **Instance role:** `AmazonSSMManagedInstanceCore` (Session Manager, Run Command), `CloudWatchAgentServerPolicy`, plus an inline policy for: reading `/school-os/<env>/*` in Parameter Store; reading `s3://<deploy bucket>/server/*`; reading and writing objects in the files bucket; and reading the RDS master-password secret (for migrations, see the open question below).
- **User data** installs `nodejs22` and `amazon-cloudwatch-agent` from the AL2023 repositories, creates the `schoolos` system user and a hardened systemd unit `school-os.service`, installs `/opt/school-os/bin/deploy.sh`, starts the CloudWatch agent (config in the SSM parameter `AmazonCloudWatch-school-os-<env>`), and runs the deploy script once.
- **ASG:** ELB health checks (`/api/health` on the target group), a 300 s grace period, and a rolling instance refresh (launch before terminate: min healthy 100%, max healthy 200%) whenever the launch template changes. `desired_capacity` is ignored after creation, because the deploy pipeline and the staging scheduler change it.

## Why the app servers have public IPs (and no NAT or VPC endpoints)

The servers need outbound HTTPS for SSM Session Manager, CloudWatch, Parameter Store, the package repos, and later SES, SMS, WhatsApp and the payment gateways. The options, per environment per month in ap-south-1:

| Option | Cost | Notes |
|---|---|---|
| **Public IPv4 per instance (chosen)** | $3.65 per instance ($0.005/h) | Inbound blocked by the security group (ALB only). Staging: 1 × 12 h/day = $1.83. Production: 2 = $7.30. |
| NAT gateway | $40.88 ($0.056/h) + $0.056/GB processed | Explicitly excluded by the spec. |
| Interface VPC endpoints (ssm, ssmmessages, ec2messages, logs, monitoring, secretsmanager) | $9.49 per endpoint per AZ ($0.013/h), so ~$114 for 6 × 2 AZs, + $0.01/GB | Still no route to third-party providers. |
| IPv6-only egress (egress-only IGW, free) | $0 | Not every AWS endpoint and Indian SMS/WhatsApp/payment provider is reachable over IPv6. Worth revisiting later. |

The S3 gateway endpoint (in `modules/network`) is free and is used for artifacts, files and the Amazon Linux repos.

## Deploy contract (for the GitHub Actions lane)

Terraform outputs `deploy_bucket_name`, `asg_name` and `server_release_parameter` for each environment.

1. **Build** on CI: `npm ci && npm run server:build`, then package a tarball whose root contains:
   - `dist/index.js` (+ `dist/index.js.map`): the esbuild bundle, started with `node dist/index.js`.
   - `package.json`: the server's package.json (`"type": "module"` matters).
   - `node_modules/`: production dependencies only, because the bundle uses `--packages=external`. They must be installable on **linux/arm64** (pure JS, or built for arm64).
2. **Upload** to `s3://<deploy_bucket_name>/server/server-<git sha>.tgz` (40-character lowercase sha).
3. **Point** the environment at it: `aws ssm put-parameter --name /school-os/<env>/infra/server_release --value <sha> --overwrite`.
4. **Roll out**, one of:
   - **SSM Run Command** (fast, ~30 s per instance): `aws ssm send-command --document-name AWS-RunShellScript --targets Key=tag:aws:autoscaling:groupName,Values=<asg_name> --max-concurrency 1 --max-errors 0 --parameters commands='/opt/school-os/bin/deploy.sh <sha>'`. The script downloads the artifact, writes `/etc/school-os/env` from Parameter Store, switches the `current` symlink, restarts the service and waits up to 120 s for `/api/health`, exiting non-zero if it never becomes healthy. `max-concurrency 1` deploys one instance at a time.
   - **Instance refresh** (slower, replaces instances): `aws autoscaling start-instance-refresh --auto-scaling-group-name <asg_name> --preferences '{"MinHealthyPercentage":100,"MaxHealthyPercentage":200}'`. New instances read the release parameter at boot.
5. **Rollback:** set the release parameter back to the previous sha and run step 4 again (`deploy.sh <previous sha>`). The last five releases stay on each instance's disk.

Until the first deploy the release parameter is `none` and instances run a tiny placeholder that answers `/api/health` with 200, so the target group is healthy and the ASG doesn't churn. Migrations run on one instance over SSM Run Command (the database is private).

Logs: `/var/log/school-os/app.log` → CloudWatch `/school-os/<env>/app`; the deploy and bootstrap logs → `/school-os/<env>/system`.

## Open question

The instance role can read the RDS master-password secret so that migrations can run on an instance. A tighter design is a separate migration role or an SSM document that runs as a different identity. Decide in Prompt 4 when `app_user` is created; set `db_master_secret_arn = null` to remove the access.
