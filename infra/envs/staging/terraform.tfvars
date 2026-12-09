# Staging: same shape as production, smaller, and off outside 09:00-21:00 IST.
# Non-secret values only. Secrets live in Parameter Store / Secrets Manager.

environment = "staging"
vpc_cidr    = "10.20.0.0/16"

# App servers: 1 x t4g.small. "standard" credits: throttle rather than bill
# surplus CPU in staging.
instance_type = "t4g.small"
# Pinned AMI: al2023-ami-2023.12.20260930.0-kernel-6.18-arm64 (3 Oct 2026).
ami_id      = "ami-0cf36b0c962e50fd7"
cpu_credits = "standard"
# min 0 and no managed desired capacity: the office-hours schedule sets
# desired 1 at 09:00 and 0 at 21:00 IST, so a plan at any hour shows no drift.
asg_min_size              = 0
asg_desired_capacity      = null
asg_office_hours_capacity = 1
# max 2 leaves room for launch-before-terminate during an instance refresh:
# the new instance must pass the /api/health check before the old one goes,
# so staging deploys have no outage. Only one instance runs otherwise.
asg_max_size                   = 2
refresh_min_healthy_percentage = 100
refresh_max_healthy_percentage = 200

# Database: db.t4g.micro, single-AZ, 20 GB gp3.
db_instance_class       = "db.t4g.micro"
db_multi_az             = false
db_allocated_storage_gb = 20
db_deletion_protection  = false
db_final_snapshot       = false
db_apply_immediately    = true
# Windows must fall while staging is running (09:00-21:00 IST).
db_backup_window      = "06:30-07:00"         # 12:00-12:30 IST
db_maintenance_window = "sat:08:00-sat:08:30" # Sat 13:30-14:00 IST
db_connections_alarm  = 80

# Files expire after 30 days; overwritten versions after 7.
storage_force_destroy         = true
files_expire_after_days       = 30
files_noncurrent_version_days = 7

noindex                   = true
alarm_on_no_healthy_hosts = false
alarm_emails              = ["ganesh.palli@utilitarianlabs.com"]

enable_office_hours_schedule = true
enable_dr_backup             = false

# The domain: staging.zocampus.in and *.staging.zocampus.in (school addresses) on CloudFront, with an ACM certificate in
# us-east-1 and the validation and alias records in the shared zocampus.in zone (infra/envs/shared-dns), looked up by
# name. The *.cloudfront.net name keeps working. The SES identity is the account-wide zocampus.in one in shared-dns, so
# ses_domain_name stays null here.
domain_name     = "staging.zocampus.in"
attach_domain   = true
dns_zone_name   = "zocampus.in"
ses_domain_name = null

# Deploy role trusted only by repo:insync360/zocampus:environment:staging.
github_repository = "insync360/zocampus"
# GitHub sends immutable OIDC subjects for this repository (owner/repo ids; checked 9 Dec 2026).
github_subject_repository = "insync360@248216871/zocampus@1401248614"
github_subject_mode       = "environment"
# Used only in workflow_ref mode: the deploy job and promote-production's
# "read staging's verified build" job both run in the staging environment.
github_allowed_workflows = ["deploy.yml", "promote-production.yml"]

# Sign-in (Prompt 5). Schools sign in at <school>.staging.zocampus.in (aarambh.staging.zocampus.in for the demo school);
# staging.zocampus.in itself is the root address (the parent's school picker, and the platform console at /platform).
# Codes and invite links go to the server log ("code from the log"); the demo school's staff get sign-ins with
# DEMO_STAFF_PASSWORD. default_school is ignored with subdomain resolution; it stays set so the apply removes no
# parameter (drop it in a later change).
school_resolution    = "subdomain"
school_base_domain   = "staging.zocampus.in"
default_school       = "aarambh"
auth_log_codes       = true
create_demo_password = true

# Documents (Prompt 9): FILE_STORE=s3, the files bucket's CORS rule for this app's origin (presigned browser PUTs), and
# the instance role's files access narrowed to Get/Put on schools/*.
enable_document_store = true

# Web push (Prompt 15): off until the keys exist. To switch it on, generate a pair on the operator's machine
# (`npx web-push generate-vapid-keys`), set the two lines below, and apply with the private key in the environment
# only: TF_VAR_vapid_private_key=<private key> terraform apply. It becomes the SecureString
# /school-os/staging/app/VAPID_PRIVATE_KEY (write-only: never in plan or state).
vapid_public_key = "BPLRfkti7CHxEGGd6B10tipptwLCEoTZz5Vq1iQO8haRQdhg8l7WMZXuRiTDMVH7R73SnyqBgXF7nUl6DuNE9Bg"
vapid_subject    = "mailto:support@zocampus.in"

# "Write with AI" (approved by the user, 1 Dec 2026): OpenAI's open-weight model, run by Bedrock in Mumbai.
ai_model = "openai.gpt-oss-120b-1:0"

# Native app push (FCM): the staging Firebase project. Its key is in Parameter Store (FCM_SERVICE_ACCOUNT_JSON).
fcm_project_id = "zocampus-stagging"

# WhatsApp sign-in codes (Meta Cloud API): the Zocollab number +91 89789 82847. Secrets are in Parameter Store.
whatsapp_phone_number_id = "1495139033681537"

# Staging only: real SMS/WhatsApp/email may reach only these (owner-approved test phone, 6 Dec 2026).
outbound_allowlist = "+919494548054"
