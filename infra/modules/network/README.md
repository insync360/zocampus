# network

The VPC, with two public and two private subnets across two availability zones, an internet gateway, route tables, a free S3 gateway endpoint, and the load-balancer and app security groups.

- **No NAT gateway** (about $41/month each, plus data). The app servers sit in the public subnets and have a public IPv4 address for outbound traffic. Their security group accepts inbound traffic only from the load balancer's security group, on the app port.
- **Private subnets** hold the **internal** load balancer and the database. Their route table has no internet route. CloudFront reaches the internal load balancer through a CloudFront VPC origin (see `modules/edge`), so the load balancer has no public IP. The VPC still needs its internet gateway, because AWS requires one for VPC origins.
- **Load balancer security group:** created here with no inbound rules. `modules/edge` adds the single inbound rule, port 80 from CloudFront's VPC-origins service security group, because that group only exists after the VPC origin has been created.
- **App egress:** 443 and 80 to anywhere (AWS APIs, package repos, providers) and 5432 to the private subnets.
- **Default security group** is emptied, so nothing uses it by accident.
- **VPC flow logs** are off by default, because CloudWatch ingestion is $0.67/GB in Mumbai. Set `enable_flow_logs = true` to log rejected traffic.

| Input              | Default                         | Notes                                              |
| ------------------ | ------------------------------- | -------------------------------------------------- |
| `environment`      | (required)                      | `staging` or `production`                          |
| `vpc_cidr`         | `10.20.0.0/16`                  | public `/24`s at .0 and .1; private at .10 and .11 |
| `azs`              | `["ap-south-1a","ap-south-1b"]` |                                                    |
| `app_port`         | `3000`                          |                                                    |
| `enable_flow_logs` | `false`                         |                                                    |

Outputs: `vpc_id`, `vpc_cidr`, `public_subnet_ids`, `private_subnet_ids`, `alb_security_group_id`, `app_security_group_id`.
