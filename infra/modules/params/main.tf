locals {
  root = "/school-os/${var.environment}"

  # Everything under <root>/app/ is written into the server's environment file
  # by the instance deploy script (last path segment = variable name).
  app_params = merge({
    APP_ENV      = var.environment
    NODE_ENV     = "production"
    PORT         = tostring(var.app_port)
    AWS_REGION   = var.region
    FILES_BUCKET = var.files_bucket_name
    # The database, signed in to with RDS IAM tokens: no password exists anywhere
    # (server/src/db/connection.ts). TLS is verified (chain and host name)
    # against the RDS CA bundle the release ships at certs/.
    #
    # DATABASE_URL is the pre-IAM setting, kept unchanged for ONE release cycle
    # so the switch works in any order: a build from before IAM sign-in still
    # finds it at boot, and the IAM build ignores it (with a warning).
    # TODO(remove DATABASE_URL): delete this line once every environment runs a
    # build with IAM sign-in (server/current and every release a rollback may
    # pick ship certs/rds-global-bundle.pem: scripts/deploy/release.sh
    # compatible), i.e. after the first IAM release has been verified in
    # production and the next release has followed it.
    DATABASE_URL = "postgres://${var.app_db_user}@${var.db_address}:${var.db_port}/${var.db_name}?sslmode=require"
    DB_AUTH      = "iam"
    DB_HOST      = var.db_address
    DB_PORT      = tostring(var.db_port)
    DB_NAME      = var.db_name
    DB_USER      = var.app_db_user
    DB_SSL_CA    = "/opt/school-os/current/certs/rds-global-bundle.pem"
    # Proxies that append to X-Forwarded-For in front of the app: CloudFront (VPC origin), then the internal ALB.
    # The API reads the client IP from that position (rate limits) and refuses to start in production without it.
    TRUSTED_PROXY_HOPS = "2"
  }, local.auth_params, local.file_params, local.push_params, local.platform_params, local.ai_params, local.fcm_params, local.whatsapp_params, local.allowlist_params, var.extra_app_params)

  # The platform console's role (Prompt 7; server/src/config.ts DB_PLATFORM_USER): without it the API has no
  # platform_app pool and every /api/platform/* route answers 503 "not configured". It also needs rds-db:connect for
  # platform_app on the instance role (compute module's db_connect_arns).
  platform_params = var.platform_db_user == null ? {} : { DB_PLATFORM_USER = var.platform_db_user }

  # "Write with AI" (server/src/ai/ai-config.ts): on when ai_model is set in tfvars (a plan-time value).
  ai_params = var.ai_model == null ? {} : {
    AI_PROVIDER          = "bedrock"
    AI_PROVIDER_APPROVED = "true"
    AI_MODEL             = var.ai_model
  }

  # Native app push (FCM; server/src/messaging/push-config.ts): on when fcm_project_id is set in tfvars. The service-account
  # key itself (FCM_SERVICE_ACCOUNT_JSON, base64 of the JSON) is a SecureString the owner puts into Parameter Store by
  # hand; it is never in Terraform state. PUSH_DELIVERY=fcm keeps web push on and adds the app's devices.
  fcm_params = var.fcm_project_id == null ? {} : {
    FCM_PROJECT_ID = var.fcm_project_id
    PUSH_DELIVERY  = "fcm"
  }

  # WhatsApp sign-in codes (Meta Cloud API; server/src/messaging/meta-whatsapp.ts): on when whatsapp_phone_number_id is
  # set. The secrets (WHATSAPP_ACCESS_TOKEN, WHATSAPP_CALLBACK_SECRET, WHATSAPP_VERIFY_TOKEN) are SecureStrings the owner
  # puts into Parameter Store by hand; they are never in Terraform state.
  whatsapp_params = var.whatsapp_phone_number_id == null ? {} : {
    WHATSAPP_PROVIDER          = "meta"
    WHATSAPP_PROVIDER_APPROVED = "true"
    WHATSAPP_PHONE_NUMBER_ID   = var.whatsapp_phone_number_id
  }

  # Staging only: the phones and emails a wired SMS/WhatsApp/email adapter may really reach (everyone else is logged as
  # suppressed). Unset leaves staging with an empty list: nothing real goes out. The server refuses it in production.
  allowlist_params = var.outbound_allowlist == null ? {} : { OUTBOUND_ALLOWLIST = var.outbound_allowlist }

  # Documents (Prompt 9; server/src/config.ts): the API stores them in the files bucket (FILES_BUCKET, AWS_REGION) and
  # hands the browser presigned links. Written only with file_store_s3, a plan-time bool (it decides a for_each key).
  file_params = var.file_store_s3 ? { FILE_STORE = "s3" } : {}

  # Web push (Prompt 15; server/src/messaging/push-config.ts): the VAPID public key and contact, plain Strings (browsers
  # receive the public key anyway). The private key is the SecureString below. Written only when vapid_public_key is
  # set in tfvars (a plan-time value: it decides for_each keys and the count below). Production NODE_ENV with the keys
  # set means real web push (PUSH_DELIVERY defaults to webpush there).
  push_params = var.vapid_public_key == null ? {} : {
    VAPID_PUBLIC_KEY = var.vapid_public_key
    VAPID_SUBJECT    = var.vapid_subject
  }

  # Sign-in (Prompt 5; server/README.md "Sign-in"). The keys of app_params are aws_ssm_parameter.app's for_each keys,
  # so they must be known at plan time: every key here is written always (booleans as "true"/"false") or depends only
  # on a tfvars value (school_base_domain, default_school), never on another resource's attribute. Values may be
  # unknown until apply (app_base_url comes from the CloudFront distribution).
  auth_params = merge(
    {
      SCHOOL_RESOLUTION = var.school_resolution
      APP_BASE_URL      = var.app_base_url
      # The app's origins, for the API's CORS/CSRF Origin check: app_origins (the app, https://*.<domain> for the school
      # subdomains, the *.cloudfront.net name), else just APP_BASE_URL.
      APP_ORIGINS          = join(",", coalesce(var.app_origins, [var.app_base_url]))
      TRUST_FORWARDED_HOST = var.trust_forwarded_host ? "true" : "false"
      AUTH_LOG_CODES       = var.auth_log_codes ? "true" : "false"
    },
    var.school_base_domain == null ? {} : {
      SCHOOL_BASE_DOMAIN = var.school_base_domain
      # The native app's dedicated API host (api.<school_base_domain>): the server reads bearer sessions only on this
      # host and cookie sessions only on school hosts. The edge needs nothing new for it (modules/edge README).
      APP_API_HOST = "api.${var.school_base_domain}"
    },
    var.default_school == null ? {} : { DEFAULT_SCHOOL = var.default_school },
  )
}

resource "aws_ssm_parameter" "app" {
  for_each = local.app_params

  name  = "${local.root}/app/${each.key}"
  type  = "String"
  value = each.value
  tier  = "Standard"
}

resource "aws_ssm_parameter" "db_master_secret_arn" {
  name  = "${local.root}/infra/db_master_secret_arn"
  type  = "String"
  value = var.db_master_secret_arn
  tier  = "Standard"
}

# IP_HASH_SECRET: the API's key for HMACs of client IPs (rate-limit keys, idempotency scopes); the API refuses to start
# in production without it. Generated by an ephemeral resource and written through a write-only argument, so the
# value never appears in a plan or in Terraform state. Terraform writes it only when ip_hash_secret_version changes:
# bump it to rotate (rate-limit windows and pre-sign-in idempotency keys simply start fresh).
ephemeral "random_password" "ip_hash_secret" {
  length  = 64
  special = false # it goes into an env file as NAME=value
}

resource "aws_ssm_parameter" "ip_hash_secret" {
  name             = "${local.root}/app/IP_HASH_SECRET"
  type             = "SecureString" # AWS-managed aws/ssm key: free, and the instance role needs no KMS grant
  value_wo         = ephemeral.random_password.ip_hash_secret.result
  value_wo_version = var.ip_hash_secret_version
  tier             = "Standard"
}

# AUTH_SECRET: the API's sign-in key (code and phone HMACs, TOTP-secret encryption); the API refuses to start in
# production without it. Generated and written like IP_HASH_SECRET: never in plan or state; bump auth_secret_version to
# rotate (move the old value to AUTH_SECRET_PREVIOUS first, by hand, so enrolled authenticators keep working).
ephemeral "random_password" "auth_secret" {
  length  = 64
  special = false
}

resource "aws_ssm_parameter" "auth_secret" {
  name             = "${local.root}/app/AUTH_SECRET"
  type             = "SecureString"
  value_wo         = ephemeral.random_password.auth_secret.result
  value_wo_version = var.auth_secret_version
  tier             = "Standard"
}

# DEMO_STAFF_PASSWORD: staging only (create_demo_password). Under /ops/, not /app/, so it is never in the API's
# environment: the operator passes it to `db:seed -- --demo-school-only` to give the demo school's staff (Priya, Meera,
# Ramesh, Shalini, Mary) sign-ins, and reads it to sign in. Never created in production (a validation refuses it), and
# the seed refuses it there too.
ephemeral "random_password" "demo_staff_password" {
  count   = var.create_demo_password ? 1 : 0
  length  = 20
  special = false
}

resource "aws_ssm_parameter" "demo_staff_password" {
  count            = var.create_demo_password ? 1 : 0
  name             = "${local.root}/ops/DEMO_STAFF_PASSWORD"
  type             = "SecureString"
  value_wo         = ephemeral.random_password.demo_staff_password[0].result
  value_wo_version = var.demo_password_version
  tier             = "Standard"
}

# VAPID_PRIVATE_KEY (Prompt 15): the server's web push signing key. A P-256 key can't come from random_password, so the
# operator generates the pair locally (`npx web-push generate-vapid-keys`), puts the public key in tfvars
# (vapid_public_key) and passes the private key only on the command line or environment (TF_VAR_vapid_private_key),
# an ephemeral variable written through a write-only argument: it never appears in a plan, in state or in the repo.
# Terraform writes it on create and whenever vapid_key_version changes; bump the version together with a new
# vapid_public_key to rotate (every browser then subscribes again at its next sign-in).
resource "aws_ssm_parameter" "vapid_private_key" {
  count            = var.vapid_public_key == null ? 0 : 1
  name             = "${local.root}/app/VAPID_PRIVATE_KEY"
  type             = "SecureString"
  value_wo         = var.vapid_private_key
  value_wo_version = var.vapid_key_version
  tier             = "Standard"
}
