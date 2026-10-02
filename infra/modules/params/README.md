# params

SSM Parameter Store layout for one environment. Standard-tier parameters and SecureStrings encrypted with the AWS-managed `aws/ssm` key cost nothing.

```
/school-os/<env>/app/APP_ENV          staging | production
/school-os/<env>/app/NODE_ENV         production
/school-os/<env>/app/PORT             3000
/school-os/<env>/app/AWS_REGION       ap-south-1
/school-os/<env>/app/FILES_BUCKET     school-os-<env>-files-<account>
/school-os/<env>/app/DATABASE_URL     postgres://app_user@<rds endpoint>:5432/school_os?sslmode=require   (no password)
/school-os/<env>/app/TRUSTED_PROXY_HOPS  2   (CloudFront VPC origin -> internal ALB -> EC2; the API refuses to start in production without it)
/school-os/<env>/infra/db_master_secret_arn  Secrets Manager ARN of the RDS master password
```

- Every parameter under `/app/` becomes an environment variable for the server. The instance boot script writes them, decrypted, to `/etc/school-os/env` (mode 0600). Secrets added later, such as the database password as `PGPASSWORD` and provider keys, go under `/app/` as **SecureString**, created by hand or by CI, never in git or in tfvars.
- `/infra/` is infrastructure plumbing and is not loaded into the app's environment.
- **The release pointer is not in Parameter Store.** It is `s3://<deploy bucket>/server/current`, per the release contract in `docs/backend/deploy.md`.

Outputs: `path_prefix`, `app_path`.
