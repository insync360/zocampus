# github-oidc

GitHub Actions deploys to AWS with no stored keys. This module creates:

- the GitHub OIDC identity provider (`token.actions.githubusercontent.com`), optionally: an AWS account holds only one,
  so exactly one Terraform root creates it and the others look it up;
- one IAM role per GitHub environment, `<name_prefix>-<env>-github-deploy`, that only jobs running in that GitHub
  environment of `insync360/zocampus` can assume (`sub = repo:insync360/zocampus:environment:<env>`). A pull request,
  another branch or a fork never matches.

Each role can do exactly the steps in `.github/workflows/deploy.yml` (see `docs/backend/deploy.md`), on that
environment's resources only:

| Step                                | Permission                                                                       | Resource                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Upload and prune the React build    | `s3:ListBucket`; `s3:PutObject`, `s3:DeleteObject`                               | the app bucket                                                             |
| Store, read and prune releases      | `s3:ListBucket`; `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`               | the deploy bucket, `server/*` and `app/*`                                  |
| Roll the servers                    | `autoscaling:StartInstanceRefresh`, `CancelInstanceRefresh`                      | the one Auto Scaling group                                                 |
| Watch the rollout                   | `autoscaling:DescribeInstanceRefreshes`, `autoscaling:DescribeAutoScalingGroups` | `*` (AWS has no resource scoping for these)                                |
| Invalidate `index.html`             | `cloudfront:CreateInvalidation`, `cloudfront:GetInvalidation`                    | the one distribution                                                       |
| (only if the buckets use a KMS key) | `kms:Decrypt`, `kms:GenerateDataKey`                                             | the keys in `kms_key_arns`                                                 |
| Promote (production)                | `s3:GetObject`                                                                   | `promote_from_bucket_name`: only `server/server-*.tgz` and `app/app-*.tgz` |

| Migrate (when `migrate` is set) | `rds-db:connect` | `migrate.db_user_arn`: the `migrator` database user only |
| Migrate: the tunnel | `ssm:StartSession` (with `ssm:SessionDocumentAccessCheck`) | `migrate.tunnel_document_arn`, and instances tagged `migrate.instance_tags` |
| Migrate: where the database is | `ssm:GetParameters` | `migrate.parameter_arns` (`DB_HOST`, `DB_PORT`, `DB_NAME`) |
| Migrate: close its session | `ssm:TerminateSession` | this account's sessions tagged `aws:ssmmessages:session-id` like `${aws:userid}*` (its own, AWS's documented form for assumed roles) |
| Migrate: its data channel | `ssmmessages:OpenDataChannel` | `arn:aws:ssm:*:*:session/${aws:userid}-*` (as in AWS's current Session Manager policy examples) |

**The migrate step** (`scripts/deploy/migrate-remote.sh`) runs the release's `dist/migrate.js` on the runner as `migrator`, signed in with an IAM token this role signs, through an SSM port-forwarding session on one app server. Sessions can only use the Session document whose destination is fixed to the database: with `ssm:SessionDocumentAccessCheck`, a `StartSession` without a document (a shell, `SSM-SessionManagerRunShell`) would need its own grant, which the role doesn't have, and the role has no `ssm:SendCommand`. The role can never read the RDS master password; the first migration, which creates the roles, is run once by an operator (`docs/backend/deploy.md`). The variable's validation refuses a `db_user_arn` that isn't `.../migrator`.

**The trade-off:** this role can run DDL as `migrator` (the owner of every table) whenever it can open a session, so a stolen deploy-role session could change the schema. That role could already ship arbitrary server code; it stays trusted only by jobs in its GitHub environment (`main` only, production behind reviewers), and the tunnel works only while an app server runs.

## Trust: `subject_mode`

| Mode                    | Trusted `sub`                                                                                                                                                                                                                          | Needs                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `environment` (default) | `repo:insync360/zocampus:environment:<env>`                                                                                                                                                                                            | nothing (GitHub's default claim)                        |
| `workflow_ref`          | `repo:insync360/zocampus:environment:<env>:job_workflow_ref:insync360/zocampus/.github/workflows/<file>@refs/heads/main`, for each file in `allowed_workflows` (default `["deploy.yml"]`; staging also lists `promote-production.yml`) | the repository's OIDC sub claim customised once (below) |

`workflow_ref` is defence in depth. Besides running in the GitHub environment, the job must run one of the named workflow files, loaded from `main`. The one-time repository setting is **run by the repository owner, never by the pipeline**:

```sh
gh api --method PUT /repos/insync360/zocampus/actions/oidc/customization/sub   --input - <<<'{"use_default":false,"include_claim_keys":["repo","context","job_workflow_ref"]}'
```

Then set `github_subject_mode = "workflow_ref"` in both environments' tfvars and apply straight away. Until that apply, the roles don't match the new claim. To revert, PUT `{"use_default":true}` and set the mode back.

## How it is wired

The provider is account-wide, so it is created once, in `infra/bootstrap` (applied once per account, local state):

```hcl
module "github_oidc" {
  source = "../modules/github-oidc"
  count  = var.create_github_oidc_provider ? 1 : 0

  create_oidc_provider = true
  environments         = {} # roles live in the env roots, next to the resources they deploy to
}
```

Each environment root (`infra/envs/staging/main.tf`, `infra/envs/production/main.tf`, which are identical) creates its one role and
passes the provider ARN, which is deterministic, so that the plan works before bootstrap has been applied:

```hcl
module "github_oidc" {
  source = "../../modules/github-oidc"

  repository           = var.github_repository # insync360/zocampus
  name_prefix          = "school-os"
  create_oidc_provider = false
  oidc_provider_arn    = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/token.actions.githubusercontent.com"
  max_session_duration = 7200

  environments = {
    (var.environment) = {
      app_bucket_name            = module.storage.app_bucket_name
      deploy_bucket_name         = module.storage.deploy_bucket_name
      asg_name                   = module.compute.asg_name
      cloudfront_distribution_id = module.edge.cloudfront_distribution_id
    }
  }

  tags = local.tags
}
```

The env roots output `deploy_role_arn` (the GitHub environment's `AWS_DEPLOY_ROLE_ARN`) next to `app_bucket`,
`deploy_bucket`, `asg_name`, `cloudfront_distribution_id` and `cloudfront_domain`. The buckets use SSE-S3, so
`kms_key_arns` is empty.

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
