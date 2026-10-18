# Suspected data leak

Someone may have seen data they should not have: another school's, another family's, a staff member's salary, a
document; or a database, bucket, log or key may be exposed. **Treat it as real until shown otherwise.** This page
covers the first hour on our side; the legal steps (DPDP Act: who must be told, by when, with what) are in the
**breach-notification runbook, `docs/runbooks/breach-notification.md` (Prompt 35)**. Follow both; don't duplicate.

## The first hour

1. **Write it down** at once: who reported it, exactly what they saw (a screenshot if they have one), the school,
   the page or address, the time. Don't forward personal data in chat; refer to it ("the screenshot Meera sent").
2. **Tell the owner now** ([contacts](contacts.md)), whatever the hour. The breach-notification runbook's clock
   starts when we become aware.
3. **Contain it**, the smallest step that stops it:
   - One screen shows the wrong data after a deploy: **roll back** ([Deploy and rollback](deploy-and-rollback.md)).
   - One person's account is misused: the school's admin removes their role (Settings → Users), which ends their
     sessions at the next request; the platform team can suspend the school if it is wider.
   - A support view should not be open: the school's admin revokes support access (Settings → Support access), or
     the platform owner ends the grant (`/platform/support`).
   - A secret leaked (in a log, a screenshot, a commit): rotate it (Parameter Store `/school-os/<env>/app/...`; for
     `AUTH_SECRET`, move the old value to `AUTH_SECRET_PREVIOUS` first: `server/README.md`, "Sign-in"), then replace
     the servers.
   - A bucket or database open to the internet: it should be impossible (Block Public Access, private subnets);
     check the bucket's Permissions tab and the security group, and close it.
4. **Keep the evidence:** don't delete logs or rows. The audit log (`audit_log`) and the platform audit are
   append-only; CloudWatch keeps the app log 14 days, so export what matters now **[not run]**:
   ```sh
   aws logs filter-log-events --region ap-south-1 --log-group-name /school-os/production/app \
     --start-time <epoch ms> --end-time <epoch ms> --filter-pattern '{ $.school_id = "<school id>" }' > evidence.json
   ```
   (Store it where only the owner can read it: it may hold personal data.)
5. **Find the scope:** which schools, which people, which data, since when. The isolation is enforced by the
   database (row-level security on every school table); the cross-school leak test suite
   (`server/src/__tests__/integration/leak/`) shows how each table is checked. A leak across schools would mean a
   route reading outside `withSchool`: a developer checks the route the report names.

## Then

- Follow `docs/runbooks/breach-notification.md` for the notification steps and records.
- Add a test that reproduces it before the fix merges.
- If the restored database is needed to see what was there earlier, restore to a **new** instance
  ([Restore](restore.md)); never over the live one.
