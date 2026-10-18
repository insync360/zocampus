# Year rollover went wrong, or a school rolled over too early

The year rollover (Prompt 34; `server/README.md`, "Student lifecycle and the year rollover") moves a school into the
next academic year in **one transaction**: it promotes, graduates and withdraws students, opens next year's fee
accounts with each balance carried as an opening balance, carries leave, makes the new year current and **archives
the old year (read-only from then on)**.

**There is no undo.** Not by a button, not by the platform team, not by a database edit: an archived year can never
be current again, and its rows are guarded against every change by the database itself (`YA001`). A restore from
backup to before the rollover is the only way back, and it loses every write made since, for every school
([Restore](restore.md)); that is a decision for the owner, never a fix. Corrections are made forward, as ordinary
records, with the tools below.

## "Too early" is mostly impossible

The commit is refused before the day after the old year ends (`too_early`; demo and training schools excepted), and
it needs a typed confirmation of the new year, the reviewed plan's hash, and every warning ticked by an admin. So a
real school can't roll over in, say, February. "Too early" in practice means **before the office had finished the old
year** (marks not published, leave not decided, refunds pending): the warnings it ticked.

## What can be corrected, and how

| Went wrong | Correct it with | Notes |
| --- | --- | --- |
| A student promoted who should have been detained, or into the wrong section | the student's place in class (Students → the student → change section / class, `PUT /students/:id/enrolment`) | Recorded as a `section_changed` event. Roll numbers follow. |
| A student marked as leaving who is staying | **Reinstate** (`POST /students/:id/reinstate`, admin): a new place in a current-year section | The withdrawn place stays closed (history). Then Fees → "Generate fee accounts" bills them as a new account, keeping the carried balance. |
| A student kept who had left | **Withdraw** (`POST /students/:id/withdraw`, dated up to 60 days back) | Issue the transfer certificate after, if needed. |
| A carried fee balance is wrong | Fees: a concession or a refund on the **new** year's account, with a reason | The old year's ledger is closed; the opening balance stays as the history of what was carried. |
| A fee structure for a class was wrong when accounts opened | Fees → Structure (new year): a new version applies to new accounts; existing accounts are corrected by concession | as for any mid-year structure change |
| Leave carried wrongly | HR → Leave: a balance adjustment with a reason (`POST /hr/leave/adjustments`) | the old year's leave ledger is frozen |
| Exams left unpublished, refunds or concessions left pending | Can't be decided in the archived year (the ticked warnings said so). Record what is needed in the new year (a refund as a new-year refund; marks as an exam in the new year if they must be kept) | Escalate to the owner. |

## How to check what the rollover did

- The rollover page (`/admin/rollover`, linked from Settings → Data; `GET /api/v1/rollover`) shows the committed
  run's figures.
- The audit log (Settings → Audit log) has `rollover.commit` with who and when, and every decision before it.
- Each student's history (`GET /students/:id/lifecycle`) lists the `promoted` / `detained` / `graduated` /
  `withdrawn` event the rollover wrote.

**Escalate** to the owner before anyone suggests restoring from backup, and to a developer if a correction above is
refused with an error that does not explain itself.
