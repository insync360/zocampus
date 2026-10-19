data "aws_caller_identity" "current" {}

locals {
  prefix     = "school-os-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id

  buckets = {
    app    = "${local.prefix}-app-${local.account_id}"
    files  = "${local.prefix}-files-${local.account_id}"
    deploy = "${local.prefix}-deploy-${local.account_id}"
  }
}

# ---------------------------------------------------------------------------
# Common settings for all three buckets: private, owner-enforced, TLS only.
# ---------------------------------------------------------------------------

resource "aws_s3_bucket" "this" {
  for_each = local.buckets

  bucket        = each.value
  force_destroy = var.force_destroy

  tags = { Name = each.value, Purpose = each.key }
}

resource "aws_s3_bucket_public_access_block" "this" {
  for_each = aws_s3_bucket.this

  bucket                  = each.value.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "this" {
  for_each = aws_s3_bucket.this

  bucket = each.value.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# The app bucket must use SSE-S3: CloudFront OAC cannot decrypt objects
# encrypted with the AWS-managed aws/s3 KMS key (its key policy can't be
# edited). The files bucket uses aws/s3 KMS with a bucket key (spec: KMS at rest).
resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  for_each = aws_s3_bucket.this

  bucket = each.value.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = each.key == "files" ? "aws:kms" : "AES256"
    }
    bucket_key_enabled = each.key == "files"
  }
}

resource "aws_s3_bucket_versioning" "files" {
  bucket = aws_s3_bucket.this["files"].id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_versioning" "deploy" {
  bucket = aws_s3_bucket.this["deploy"].id
  versioning_configuration {
    status = "Enabled"
  }
}

# ---------------------------------------------------------------------------
# Documents (Prompt 9): the browser PUTs a file straight to the files bucket
# with a presigned URL the API signed for host, content-type and content-length
# (server/src/storage/s3.ts presignPut). Content-Length is set by the browser
# and is not a CORS request header, so content-type is the only one to allow.
# Downloads are presigned GETs opened by navigation (no CORS); GET and HEAD are
# allowed anyway so a fetch() of a download link also works. Only the app's
# origin(s); no rule at all when files_cors_enabled is false. The switch is a
# plain bool because the origins can include the CloudFront name, which a first
# apply doesn't know yet (count must be known at plan time).
# ---------------------------------------------------------------------------

resource "aws_s3_bucket_cors_configuration" "files" {
  count = var.files_cors_enabled ? 1 : 0

  bucket = aws_s3_bucket.this["files"].id

  cors_rule {
    id              = "app-document-uploads"
    allowed_methods = ["PUT", "GET", "HEAD"]
    allowed_origins = var.files_cors_allowed_origins
    allowed_headers = ["content-type"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

# ---------------------------------------------------------------------------
# Lifecycle
# ---------------------------------------------------------------------------

resource "aws_s3_bucket_lifecycle_configuration" "files" {
  bucket = aws_s3_bucket.this["files"].id

  # Production: move objects to Intelligent-Tiering after 90 days.
  dynamic "rule" {
    for_each = var.files_expire_after_days == null ? [1] : []
    content {
      id     = "intelligent-tiering"
      status = "Enabled"
      filter {}
      transition {
        days          = var.files_transition_to_intelligent_tiering_days
        storage_class = "INTELLIGENT_TIERING"
      }
    }
  }

  # Staging: delete objects after N days.
  dynamic "rule" {
    for_each = var.files_expire_after_days == null ? [] : [1]
    content {
      id     = "expire-current"
      status = "Enabled"
      filter {}
      expiration {
        days = var.files_expire_after_days
      }
    }
  }

  rule {
    id     = "noncurrent-and-multipart"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = var.files_noncurrent_version_days
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.files]
}

resource "aws_s3_bucket_lifecycle_configuration" "deploy" {
  bucket = aws_s3_bucket.this["deploy"].id

  # No expiry of current objects: server/current, server/history and
  # server/verified must never disappear, and the deploy workflow prunes old
  # release archives itself (scripts/deploy/release.sh prune keeps 10). Only
  # superseded versions (every deploy overwrites current/history) and
  # abandoned multipart uploads are cleaned up.
  rule {
    id     = "noncurrent-and-multipart"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = var.deploy_noncurrent_version_days
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  depends_on = [aws_s3_bucket_versioning.deploy]
}

# ---------------------------------------------------------------------------
# TLS-only policies for the files and deploy buckets. The app bucket's policy
# (CloudFront OAC read + TLS only) lives in modules/edge, because it needs the
# distribution ARN.
# ---------------------------------------------------------------------------

data "aws_iam_policy_document" "tls_only" {
  for_each = toset(["files", "deploy"])

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.this[each.key].arn, "${aws_s3_bucket.this[each.key].arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "tls_only" {
  for_each = toset(["files", "deploy"])

  bucket = aws_s3_bucket.this[each.key].id
  policy = data.aws_iam_policy_document.tls_only[each.key].json

  depends_on = [aws_s3_bucket_public_access_block.this]
}
