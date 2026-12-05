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
/school-os/<env>/app/AUTH_SECRET         SecureString, 64 random characters (sign-in keys; generated like IP_HASH_SECRET)
/school-os/<env>/app/SCHOOL_RESOLUTION   subdomain | default   (staging: subdomain since 3 Oct 2026)
/school-os/<env>/app/SCHOOL_BASE_DOMAIN  <domain>               (with subdomain; staging: staging.zocampus.in)
/school-os/<env>/app/APP_API_HOST       api.<domain>           (with subdomain: the native app's API host, e.g. api.staging.zocampus.in)
/school-os/<env>/app/DEFAULT_SCHOOL      aarambh                (with default)
/school-os/<env>/app/APP_BASE_URL        https://<cloudfront domain or domain_name>   (invite links)
/school-os/<env>/app/AUTH_LOG_CODES      true                   (staging only: sign-in codes in the log)
/school-os/<env>/app/APP_ORIGINS         app_origins joined with commas (else APP_BASE_URL): the API's CORS/CSRF Origin check;
                                         https://*.<domain> = one school subdomain (server/src/http/origins.ts)
/school-os/<env>/app/TRUST_FORWARDED_HOST true (with the edge's X-Forwarded-Host function)
/school-os/<env>/app/VAPID_PUBLIC_KEY    web push public key (Prompt 15; with vapid_public_key)
/school-os/<env>/app/VAPID_SUBJECT       mailto: or https: contact for the push services (with vapid_public_key)
/school-os/<env>/app/VAPID_PRIVATE_KEY   SecureString, the web push signing key (TF_VAR_vapid_private_key; never in plan or state)
/school-os/<env>/ops/DEMO_STAFF_PASSWORD SecureString, staging only (create_demo_password); not in the API's environment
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

**Sign-in (Prompt 5; `server/README.md`, "Sign-in").** `AUTH_SECRET` is generated and rotated exactly like
`IP_HASH_SECRET` (`auth_secret_version`); before bumping it, copy the current value to
`/school-os/<env>/app/AUTH_SECRET_PREVIOUS` by hand so enrolled authenticator apps keep working. The other settings
come from `school_resolution`, `school_base_domain`, `default_school`, `app_base_url` (set by the env root from the
domain or the CloudFront domain) `auth_log_codes`, and `trust_forwarded_host` (from the edge module, whose `/api/*` CloudFront function always overwrites
`X-Forwarded-Host` with the viewer's host). `create_demo_password` (staging only; a validation refuses it,
and `auth_log_codes`, in production) makes `/ops/DEMO_STAFF_PASSWORD` (outside `/app/`, so the API never has it), which the operator passes to
`db:seed -- --demo-school-only` to give
the demo school's staff sign-ins; read it from Parameter Store to sign in as Priya, Meera, Ramesh, Shalini or Mary.

**Web push (Prompt 15; `server/README.md`, "Notifications and web push").** Off until `vapid_public_key` is set. A
VAPID key is a P-256 key pair, which `random_password` can't make, so the operator generates it locally
(`npx web-push generate-vapid-keys`), sets `vapid_public_key` and `vapid_subject` in `infra/envs/<env>/terraform.tfvars`,
and applies with the private key only in the environment: `TF_VAR_vapid_private_key=<key> terraform apply`. The
variable is `ephemeral` and the parameter is written through `value_wo`, so the key never appears in a plan, in state,
in tfvars or in git. Terraform writes it only on create and when `vapid_key_version` changes, but the provider needs a
value on every plan, so with push on every plan and apply of that environment needs `TF_VAR_vapid_private_key` (a
validation says so). Not checked with a real `terraform plan` yet (no Terraform on the build machine). Rotate by bumping the version
together with a new public key: until a device re-subscribes, the push service answers 403 for it, and the app
re-subscribes every signed-in device that already allowed notifications with the new key on its next load (no prompt).
