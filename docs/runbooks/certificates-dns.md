# Certificates and DNS

Addresses: `zocampus.in` (Route 53 hosted zone, `infra/envs/shared-dns`), schools at `<school>.zocampus.in`, staging
at `staging.zocampus.in` and `<school>.staging.zocampus.in`. HTTPS is CloudFront's, with an **ACM certificate in
us-east-1** (CloudFront requires that region), validated by DNS records in the zone. ACM renews DNS-validated
certificates by itself while those validation records stay in the zone. A CAA record allows only Amazon to issue.

## "Your connection is not private", or a certificate error

1. Which name, and what does it serve? **[not run]** (any machine with curl):
   ```sh
   curl -sv https://staging.zocampus.in/api/health 2>&1 | grep -E 'subject:|expire date:|issuer:|SSL certificate'
   ```
2. In ACM (console → **N. Virginia, us-east-1** → Certificate Manager): the certificate's status and expiry.
   **[not run]**
   ```sh
   aws acm list-certificates --region us-east-1 \
     --query 'CertificateSummaryList[].[DomainName,Status,NotAfter,RenewalEligibility]' --output text
   ```
3. Status `PENDING_VALIDATION` or a failed renewal: the validation CNAME is missing from the zone. Compare the
   certificate's "Domains" validation records with Route 53 → `zocampus.in` records. They are Terraform-managed
   (`infra/envs/shared-dns` and `infra/modules/edge`): restore them with `terraform plan` / `apply` in that
   directory (the owner's OK: it is an infrastructure change), never by hand-editing records Terraform owns.

## A school's address doesn't resolve, or opens the wrong thing

1. **[not run]**
   ```sh
   nslookup <school>.zocampus.in
   nslookup staging.zocampus.in
   ```
   Both should be aliases of the CloudFront distribution (`d....cloudfront.net` addresses).
2. A typo in the address: schools' subdomains are listed in the platform console → Schools.
3. "There is no school at this address" (404 `school_not_found`): the address resolves and the API is up, but no
   school has that subdomain (or the school's state closes sign-in: [A school locked out](school-locked-out.md)).
4. The whole domain is down: Route 53's health (AWS Health Dashboard) and the domain's registration (renewal date,
   name servers at the registrar = the zone's NS records). An expired domain is the registrar account owner's job.

**Escalate** to the owner for anything at the registrar or in Terraform.
