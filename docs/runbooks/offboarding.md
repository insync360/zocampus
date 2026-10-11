# Runbook: offboarding a school

How a school leaves Zocampus (School OS): its data is exported and handed over, then deleted on a date agreed with
the school, and a certificate of deletion is written. PRD: CMP-3. Code: `server/src/platform/offboarding.ts`,
migration `0034_dpdp.sql`. Only a platform **owner** can do any step; support can read.

Nothing here is automatic. No job deletes a school; a person runs each step.

## Before you start

- The school has asked to leave **in writing**, and you have agreed a deletion date with it **in writing**. Keep the
  message: you will summarise it in step 2 (who agreed, when, how).
- LAWYER: the contract should say how long after termination the data is kept and when it is deleted. The product
  does not set a waiting period of its own: the date is whatever was agreed, and deletion cannot run before it.
- Invoices are settled or written off as you decide; tax invoices stay either way.
- The demo school can never be offboarded.

## Steps (platform console → Schools → the school → Offboarding)

0. **Move the school to Offboarded** (the button on the school's page; it is one-way). Nobody at the school can
   sign in after this, so do it only when the school has stopped using the product.
1. **Export.** "Prepare the export" builds zip files in the background: one CSV per table (open format, UTF-8,
   header row), every stored file under its storage path, a `files.csv` list and a `README.txt`. Left out, and named
   in the README: sign-in sessions and codes, secret columns (hashes, tokens, sealed gateway keys and bank numbers),
   the platform's own records about the school (its invoices, usage counts), and the platform team's internal notes
   on support tickets. The sign-in accounts table is not in the export (it has no school column); every person's
   name, phone and email is in the staff and guardian files. A stored file over 64 MB is listed in `files.csv` but
   not copied in: fetch it separately if there is one. Large schools get several parts of at most 512 MB.
   One difference from the school's own export (Settings → Privacy → Exports): the platform may not read the raw
   payloads a payment gateway sent (`gateway_events.payload`), so those columns are left out here and the README
   names them. The payments themselves are complete. If the school wants the raw payloads, its admin takes the
   school's own export **before** the school is moved to Offboarded.
   If any table cannot be read at all, the export fails and says which one; it never leaves a table out silently.
   Download each part with its button: a link lasts **five minutes** and each one is written to the platform audit.
   Hand the files to the school's named contact by a channel agreed with the school. **Never by email attachment
   or a public link.** Ask the school to confirm in writing that it has opened them.
2. **Record the agreed date** and how it was agreed. The date can be today or later, never earlier. It can be
   changed until deletion starts (each change is audited).
3. **Dry run.** Lists every table with its row count, the number of files, the sign-in accounts that belong to no
   other school, and what is kept. Nothing changes. Compare it with the export's README: the same tables.
4. **Delete**, on or after the agreed date. Type the school's subdomain to confirm. The deletion then runs in the
   background (several minutes for a large school); the page shows "running", then the certificate. In order:
   1. a rehearsal: the whole row deletion is run and rolled back. If any record can't be deleted it stops here, with
      nothing removed, and says why;
   2. every file under the school's prefix in the file store is deleted;
   3. in one database transaction, every row the school has in every table with a `school_id` is deleted, the
      school's own row is cleared of contacts and settings, and accounts that belong to no other school are deleted;
   4. the certificate is written: what was deleted (rows per table, files, accounts), what was kept and why, who ran
      it and when, and a SHA-256 of the certificate.
   While it runs, no new export can be prepared and the date can't be changed. If it stops, the page says why:
   - stopped **before anything was removed** (the rehearsal refused, or the file store would not delete): the school
     is back at "scheduled", the export is still there to download, the date can still be changed;
   - stopped **after files had gone**: it stays "deleting"; run it again: files that are gone stay gone, and the
     database step is all or nothing.
   Two people cannot run it at once. If the server restarts while it runs, the page says "running" for up to 45
   minutes, then "stopped": run it again.
   **One owner can do every step alone, on one day.** Until the owner decides otherwise (a second owner's
   confirmation, a minimum wait), the control is this runbook: a second person on the team reads the school's
   written agreement and the dry run before step 4.
5. **Send the certificate** to the school (Print this certificate → PDF).

## What is kept, and why

| Kept                                                         | Why                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| The school's name, address, GSTIN and plan (`schools`)        | Tax invoices refer to the school. Contacts, settings and the test whitelist are cleared |
| Tax invoices, credit notes, payments, notices (`billing_*`)   | GST documents from a gapless series have no delete path by design (PRD BILL-3)        |
| Daily usage counts (`usage_daily`)                            | The basis of those invoices; counts only                                              |
| The platform's audit of its own actions (`platform_audit`)    | Cannot be edited or deleted                                                          |
| The school's audit log (`audit_log`), personal details masked | Cannot be edited or deleted (PRD AUTH-8)                                              |
| The offboarding record and certificate                       | Proof of what was exported and deleted                                                |

LAWYER: confirm (a) that keeping the school's audit log after offboarding is right, and for how long; it holds
masked personal details and record ids; (b) the period for tax invoices; (c) whether the school's own row may keep
its address and GSTIN indefinitely.

## Copies outside the live system

The deletion does not reach these, and the certificate says so. They expire on their own schedule:

| Copy                                   | Expires                                                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Database automated backups (RDS)       | After `backup_retention_days` (Terraform `infra/modules/database`, default 7 days)                         |
| Disaster-recovery backups              | Only if `enable_dr_backup` is on; see `infra/modules/backup` for its retention                             |
| Earlier versions of files (S3)         | The files bucket is versioned: a delete leaves the old version until `files_noncurrent_version_days` (production 90, staging 7) |
| Application logs                       | Names, phones and emails are masked in logs; they expire on the log group's retention                      |
| The export files we prepared           | Deleted with the school's files in step 4                                                                  |

**Never restore a backup for an offboarded school.** If a database restore is ever needed for another reason while
an offboarded school's data is still inside the backup window, run step 4's database deletion again on the restored
database before it serves traffic (the school's `school_offboardings` row is restored with it; LAWYER: confirm
this is the right handling).

## Before the first real offboarding on AWS

- **The API's instance role cannot delete or list files yet.** With `files_documents_only = true`
  (`infra/modules/compute/main.tf`) the role has only `s3:GetObject` and `s3:PutObject` on `schools/*`. Deleting a
  school's files (and an erased student's, and expired exports) needs `s3:DeleteObject` on `schools/*` and
  `s3:ListBucket` limited to the `schools/` prefix. This change is **not** in the Terraform yet: it widens what a
  compromised server could do, so it is the owner's decision. Until it is applied, step 4 stops after its rehearsal
  with nothing deleted and the school back at "scheduled"; individual erasure and the retention job stop the same
  way when they have files to remove (an erasure request is left as it was: not started).
- Try the whole runbook on staging with a throwaway school first.
