# Database CA bundle

`rds-global-bundle.pem` is Amazon RDS's global certificate bundle: the root and intermediate CAs for every AWS region
(111 certificates, including the three `Amazon RDS ap-south-1 Root CA` roots: RSA2048 G1, RSA4096 G1 and ECC384 G1).
Node's trust store doesn't include them, so the server verifies the database's TLS certificate against this file
(`DB_SSL_CA`, `server/src/db/connection.ts`): the chain must lead to one of these CAs and the certificate must name the
host it connects to (libpq's `verify-full`).

- **Source:** https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem (AWS's published download URL for
  the global bundle).
- **Downloaded:** 3 October 2026. The server's `Last-Modified` was Tue, 29 Sep 2026 23:32:50 GMT, `ETag`
  `"06facfee454987e03cb551b295866364"`, 169,984 bytes, sha256
  `fe45bbebf92ad3e27a583bbb2ddd1553c521ed4d49af5514dc0a40372ea5395c`.
- **Shipped** in every release archive as `certs/rds-global-bundle.pem` (`scripts/deploy/package-server.sh`, which
  refuses to package without it). On the servers it is `/opt/school-os/current/certs/rds-global-bundle.pem`
  (Parameter Store `/school-os/<env>/app/DB_SSL_CA`).
- **Staging's instance** uses the `rds-ca-rsa2048-g1` certificate authority (checked 3 Oct 2026), valid to 2061.

**Refreshing it:** download the same URL again, compare, commit, and update the date and checksum above. Do it when AWS
announces a CA rotation, or before changing an instance's certificate authority. Certificates are public, so this is
not a secret.
