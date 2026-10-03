# params

SSM Parameter Store layout for one environment. Standard-tier parameters and SecureStrings encrypted with the AWS-managed `aws/ssm` key cost nothing.

```
/school-os/<env>/app/APP_ENV          staging | production
/school-os/<env>/app/NODE_ENV         production
/school-os/<env>/app/PORT             3000
/school-os/<env>/app/AWS_REGION       ap-south-1
/school-os/<env>/app/FILES_BUCKET     school-os-<env>-files-<account>
/school-os/<env>/app/DB_AUTH          iam   (RDS IAM tokens; no database password exists)
/school-os/<env>/app/DB_HOST          <rds endpoint>   (TLS is verified against this name)
/school-os/<env>/app/DB_PORT          5432
/school-os/<env>/app/DB_NAME          school_os
/school-os/<env>/app/DB_USER          app_user
/school-os/<env>/app/DB_SSL_CA        /opt/school-os/current/certs/rds-global-bundle.pem   (shipped in the release)
/school-os/<env>/app/TRUSTED_PROXY_HOPS  2   (CloudFront VPC origin -> internal ALB -> EC2; the API refuses to start in production without it)
/school-os/<env>/app/IP_HASH_SECRET      SecureString, 64 random characters (generated; never in plan or state)
/school-os/<env>/infra/db_master_secret_arn  Secrets Manager ARN of the RDS master password
```

- Every parameter under `/app/` becomes an environment variable for the server. The instance boot script writes them, decrypted, to `/etc/school-os/env` (mode 0600). Secrets added later, such as provider keys, go under `/app/` as **SecureString**, created by hand or by CI, never in git or in tfvars. There is no database password to add: the API signs in with IAM tokens.
- **`DATABASE_URL` stays for one release cycle**, unchanged (`postgres://app_user@<endpoint>:5432/school_os?sslmode=require`, no password), so the switch to IAM works in any order: a build from before IAM sign-in still finds it at boot, and the IAM build ignores it with a warning. Remove it (the TODO in `main.tf`) once every environment runs an IAM build and no rollback target predates it. `extra_app_params` may not set it. `app_db_user` may only be `app_user`.
- The migrate step reads `DB_HOST`, `DB_PORT` and `DB_NAME` from here too (the deploy role may read just those three).
- `/infra/` is infrastructure plumbing and is not loaded into the app's environment.
- **The release pointer is not in Parameter Store.** It is `s3://<deploy bucket>/server/current`, per the release contract in `docs/backend/deploy.md`.

**`IP_HASH_SECRET`** is the API's key for HMACs of client IPs (rate-limit keys and idempotency scopes); the API refuses to start in production without it. An `ephemeral "random_password"` generates it and `aws_ssm_parameter` writes it through the write-only `value_wo`, so the value never appears in a plan or in Terraform state (Terraform >= 1.11, `hashicorp/random` >= 3.7). It is encrypted with the AWS-managed `aws/ssm` key, which the instance role can decrypt through SSM without a KMS grant; the boot script reads `/app/` with `--with-decryption`.

- **Rotate:** bump `ip_hash_secret_version` (default 1; set it in the env root, e.g. `ip_hash_secret_version = 2` in `infra/envs/<env>/terraform.tfvars`) and apply; Terraform writes a newly generated value, and the next instance refresh picks it up. Current rate-limit windows and pre-sign-in idempotency keys simply start fresh.
- Terraform writes the value only when the version changes, so editing it by hand in Parameter Store sticks until the next bump.

Outputs: `path_prefix`, `app_path`.
