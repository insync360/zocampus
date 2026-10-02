# network

VPC with two public and two private subnets across two availability zones, an internet gateway, route tables, a free S3 gateway endpoint, and the load-balancer and app security groups.

- **No NAT gateway** (about $33/month each plus data). App servers sit in the public subnets with a public IPv4 address for outbound traffic, and their security group accepts inbound traffic only from the load balancer's security group, on the app port.
- **Private subnets** hold only the database. Their route table has no internet route.
- **Load balancer security group:** port 80 only from the AWS-managed prefix list `com.amazonaws.global.cloudfront.origin-facing`. Together with the secret origin header checked by the listener (modules/edge), only our CloudFront distribution can reach the API.
- **App egress:** 443 and 80 to anywhere (AWS APIs, package repos, providers) and 5432 to the private subnets.
- **Default security group** is emptied so nothing uses it by accident.
- **VPC flow logs** are off by default (CloudWatch ingestion is $0.67/GB in Mumbai). Set `enable_flow_logs = true` to log rejected traffic.

| Input | Default | Notes |
|---|---|---|
| `environment` | (required) | `staging` or `production` |
| `vpc_cidr` | `10.20.0.0/16` | public `/24`s at .0, .1; private at .10, .11 |
| `azs` | `["ap-south-1a","ap-south-1b"]` | |
| `app_port` | `3000` | |
| `enable_flow_logs` | `false` | |

Outputs: `vpc_id`, `vpc_cidr`, `public_subnet_ids`, `private_subnet_ids`, `alb_security_group_id`, `app_security_group_id`.
