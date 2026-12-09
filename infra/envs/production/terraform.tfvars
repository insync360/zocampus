# Production. Every apply needs the user's approval (the first one was approved on 19 Oct 2026).
# Non-secret values only. Secrets live in Parameter Store / Secrets Manager.

environment = "production"
vpc_cidr    = "10.30.0.0/16"

# App servers: 2 x t4g.small across ap-south-1a/1b, up to 4.
instance_type = "t4g.small"
# Pinned AMI: al2023-ami-2023.12.20260930.0-kernel-6.18-arm64 (3 Oct 2026).
ami_id               = "ami-0cf36b0c962e50fd7"
cpu_credits          = "unlimited"
asg_min_size         = 2
asg_desired_capacity = 2
asg_max_size         = 4
# Launch before terminate: both replacements must pass the health check before
# the old pair goes (up to 4 instances during a refresh, never fewer than 2 in
# service). 50/200 is not allowed: AWS requires max - min <= 100.
refresh_min_healthy_percentage = 100
refresh_max_healthy_percentage = 200

# Database: db.t4g.small, single-AZ for now (spec), 20 GB gp3 autoscaling to 100 GB.
db_instance_class           = "db.t4g.small"
db_multi_az                 = false
db_allocated_storage_gb     = 20
db_max_allocated_storage_gb = 100
db_deletion_protection      = true
db_final_snapshot           = true
db_apply_immediately        = false
db_backup_window            = "20:00-20:30"         # 01:30-02:00 IST
db_maintenance_window       = "sun:21:00-sun:21:30" # Mon 02:30-03:00 IST
db_connections_alarm        = 180

# Files: Intelligent-Tiering after 90 days; overwritten versions kept 90 days.
storage_force_destroy         = false
files_expire_after_days       = null
files_noncurrent_version_days = 90

noindex                   = false
alb_deletion_protection   = true
alarm_on_no_healthy_hosts = true
alarm_emails              = ["ganesh.palli@utilitarianlabs.com"]

enable_office_hours_schedule = false
enable_dr_backup             = true

# The domain: zocampus.in and *.zocampus.in (school addresses, and platform.zocampus.in for the console) on
# CloudFront, with an ACM certificate in us-east-1 and the validation and alias records in the shared zocampus.in zone
# (infra/envs/shared-dns), looked up by name. *.zocampus.in never matches *.staging.zocampus.in (one label only). The
# SES identity is the account-wide zocampus.in one in shared-dns, so ses_domain_name stays null here.
domain_name     = "zocampus.in"
attach_domain   = true
dns_zone_name   = "zocampus.in"
ses_domain_name = null

# Deploy role trusted only by repo:insync360/zocampus:environment:production.
github_repository = "insync360/zocampus"
# GitHub sends immutable OIDC subjects for this repository (owner/repo ids; checked 9 Dec 2026).
github_subject_repository = "insync360@248216871/zocampus@1401248614"
github_subject_mode       = "environment"
github_allowed_workflows  = ["deploy.yml"]
# Promote the exact archives staging verified (read-only access to staging's
# deploy bucket: server/server-*.tgz and app/app-*.tgz).
promote_from_environment = "staging"

# Sign-in (Prompt 5): schools sign in at <school>.zocampus.in; zocampus.in itself is the root address (the parent's
# school picker). Codes are never logged here and there is no demo password.
school_resolution  = "subdomain"
school_base_domain = "zocampus.in"

# Documents (Prompt 9): FILE_STORE=s3, the files bucket's CORS rule for this app's origins (presigned browser PUTs), and
# the instance role's files access narrowed to Get/Put on schools/*.
enable_document_store = true

# "Write with AI": OpenAI's open-weight model, run by Bedrock in Mumbai (on staging since 1 Dec 2026). The API reads it at
# boot, so it starts with the first release. That must be b0c70ba or later: an older build refuses this model id at boot.
ai_model = "openai.gpt-oss-120b-1:0"

# Native app push (FCM): the production Firebase project. Its key is in Parameter Store (FCM_SERVICE_ACCOUNT_JSON, base64).
fcm_project_id = "zocampus-610f7"

# WhatsApp sign-in codes (Meta Cloud API): the Zocollab number +91 89789 82847. Secrets are in Parameter Store.
whatsapp_phone_number_id = "1495139033681537"
