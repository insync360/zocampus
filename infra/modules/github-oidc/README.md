# github-oidc

GitHub Actions deploys to AWS with no stored keys. This module creates:

- the GitHub OIDC identity provider (`token.actions.githubusercontent.com`), optionally: an AWS account holds only one,
  so exactly one Terraform root creates it and the others look it up;
- one IAM role per GitHub environment, `<name_prefix>-<env>-github-deploy`, that only jobs running in that GitHub
  environment of `insync360/zocampus` can assume (`sub = repo:insync360/zocampus:environment:<env>`). A pull request,
  another branch or a fork never matches.

Each role can do exactly the steps in `.github/workflows/deploy.yml` (see `docs/backend/deploy.md`), on that
environment's resources only:

| Step                                | Permission                                                                       | Resource                                    |
| ----------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------- |
| Upload and prune the React build    | `s3:ListBucket`; `s3:PutObject`, `s3:DeleteObject`                               | the app bucket                              |
| Store, read and prune releases      | `s3:ListBucket`; `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`               | the deploy bucket, `server/*` and `app/*`   |
| Roll the servers                    | `autoscaling:StartInstanceRefresh`, `CancelInstanceRefresh`                      | the one Auto Scaling group                  |
| Watch the rollout                   | `autoscaling:DescribeInstanceRefreshes`, `autoscaling:DescribeAutoScalingGroups` | `*` (AWS has no resource scoping for these) |
| Invalidate `index.html`             | `cloudfront:CreateInvalidation`, `cloudfront:GetInvalidation`                    | the one distribution                        |
| (only if the buckets use a KMS key) | `kms:Decrypt`, `kms:GenerateDataKey`                                             | the keys in `kms_key_arns`                  |

The database migration step (Prompts 3 and 4) will add its own permissions here when it stops being a no-op.

## Wiring it in (lane A)

The provider is account-wide, so create it once. The simplest place is `infra/bootstrap` (applied once per account):

```hcl
module "github_oidc" {
  source = "../modules/github-oidc"

  create_oidc_provider = true
  environments         = {} # roles live in the env roots, next to the resources they deploy to
}
```

Then in `infra/envs/staging/main.tf` (and the same in `infra/envs/production/main.tf` with `production`):

```hcl
module "github_oidc" {
  source = "../../modules/github-oidc"

  repository           = "insync360/zocampus"
  name_prefix          = "school-os"
  create_oidc_provider = false # created by infra/bootstrap; looked up here by URL

  environments = {
    staging = {
      app_bucket_name            = module.storage.app_bucket_name           # adjust to lane A's module outputs
      deploy_bucket_name         = module.storage.deploy_bucket_name
      asg_name                   = module.compute.asg_name
      cloudfront_distribution_id = module.cdn.distribution_id
      # kms_key_arns             = [module.storage.kms_key_arn]             # only if the buckets use SSE-KMS
    }
  }

  tags = local.tags
}

output "github_deploy_role_arn" {
  description = "Set as the AWS_DEPLOY_ROLE_ARN variable of the GitHub 'staging' environment."
  value       = module.github_oidc.role_arns["staging"]
}
```

If the account already has a GitHub OIDC provider (made by hand or by another project), leave `create_oidc_provider`
false everywhere; the module finds it by URL. Pass `oidc_provider_arn` to skip the lookup.

The environment key (`staging`, `production`) must equal the GitHub environment name exactly: it is part of the
trusted subject.

## Inputs

| Name                   | Type        | Default              | Description                                                                                                                         |
| ---------------------- | ----------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `repository`           | string      | `insync360/zocampus` | `owner/name` of the repository whose environments may assume the roles.                                                             |
| `name_prefix`          | string      | `school-os`          | Prefix for role and policy names.                                                                                                   |
| `create_oidc_provider` | bool        | `false`              | Create the account's GitHub OIDC provider.                                                                                          |
| `oidc_provider_arn`    | string      | `""`                 | Existing provider ARN; looked up by URL when empty.                                                                                 |
| `environments`         | map(object) | `{}`                 | Per GitHub environment: `app_bucket_name`, `deploy_bucket_name`, `asg_name`, `cloudfront_distribution_id`, optional `kms_key_arns`. |
| `max_session_duration` | number      | `7200`               | Role session limit in seconds (the deploy job asks for 7200).                                                                       |
| `tags`                 | map(string) | `{}`                 | Tags for every resource.                                                                                                            |

## Outputs

| Name                | Description                                                         |
| ------------------- | ------------------------------------------------------------------- |
| `oidc_provider_arn` | The provider's ARN (created or looked up).                          |
| `role_arns`         | `{ <env> = <role ARN> }`: each environment's `AWS_DEPLOY_ROLE_ARN`. |
| `role_names`        | `{ <env> = <role name> }`.                                          |

## Tests

`terraform test` plans the module with stubbed credentials (no AWS calls) and checks the trust subjects and resource
scoping. CI runs it in the Terraform job.

```sh
terraform -chdir=infra/modules/github-oidc init -backend=false
terraform -chdir=infra/modules/github-oidc test
```
