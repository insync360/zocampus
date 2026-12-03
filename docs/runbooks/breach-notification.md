# Runbook: personal data breach

**Status: draft. A lawyer must review this before the first school goes live.** Wherever the law decides something
(who must be told, in what form, by when), this runbook leaves a marked gap instead of guessing. Search for
`LAWYER:` to find every one. PRD: CMP-4.

A personal data breach here means: personal data held in ZoCampus (School OS) was seen, copied, changed, lost or
destroyed by someone who should not have been able to, or made unavailable when it should be available. It covers a
mistake as well as an attack: a file sent to the wrong parent is a breach.

## Who does what

| Role                     | Who                                                                           | Does                                                                   |
| ------------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Incident lead            | The platform owner on call (name and phone: fill in before go-live)           | Runs this runbook, decides containment, keeps the incident record      |
| School contact           | The school's grievance officer (Settings → Privacy → Contact), else its admin | Receives our notice, tells its parents and staff, deals with its board |
| Legal                    | LAWYER: name and phone of the firm to call                                    | Decides whether and how the regulator and the people affected are told |
| Engineering              | Whoever is on call                                                            | Contains, investigates, fixes                                          |

Roles between us and the school: the school decides why and how its students' data is used; we process it for the
school. LAWYER: confirm which of us is the "Data Fiduciary" and which the "Data Processor" for each kind of data
(students and parents; school staff; our own billing contacts), and so who owes each notice below. Until then, we
tell the school about everything and the school and its lawyer decide what the school must send.

## The first hour

1. **Write down the time you learned of it** and who told you. Every later deadline is counted from a time; record
   it in IST. Open an incident record (template at the end) and keep it up to date as you go.
2. **Contain it, without destroying evidence.**
   - A stolen or misused account: there is no "end this person's sessions" button yet (a known gap). Delete the
     account's rows in `sessions` through the database sign-in in `server/README.md` ("Signing in to the database
     on AWS"), then have the person set a new password. If that would take too long, suspend the school (next line).
   - A support view being misused: the school's admin ends it at once in Settings → Support access; the owner ends
     it from the platform console.
   - A school-wide problem: move the school to **Suspended** in the platform console (nobody at the school can sign
     in; data is untouched).
   - A leaked secret (database, storage, payment or messaging key): rotate it in Parameter Store and redeploy.
     Never paste a secret into a ticket or chat.
   - A leaked download link: links last five minutes; an export file is removed after seven days. To remove one
     now, delete the file under the school's `exports/` prefix in the files bucket.
   - A bug that exposes data: take the route out of service (roll back the release: `docs/backend/deploy.md`).
   - Do **not** delete logs, the audit log or the affected rows. Do not restore over the database.
3. **Tell the incident lead and legal.** Phone, not chat.

## Finding out what happened

Work out, and write in the incident record: what data, whose, which schools, how many people, from when to when,
whether it was only seen or also copied or changed, and whether it is still going on.

| Question                               | Where to look                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Who signed in, from where              | School audit log (Settings → Audit log, area "Auth"); platform audit (`/platform/audit`, "Sign-ins")                      |
| Who changed what                       | School audit log: every sensitive write has who, before, after, when. It cannot be edited or deleted                      |
| Who downloaded an export               | School audit log, action "Data export download link issued"; platform audit "Offboarding export download link issued"     |
| What a support view read               | School audit log, area "Support" (each page viewed)                                                                       |
| Requests by request id, IP hash, route | Application logs (CloudWatch). Phone numbers, emails and names are masked there; IPs are stored only as a keyed hash      |
| Direct database access                 | RDS logs and CloudTrail (IAM sign-ins to the database)                                                                    |
| Direct file access                     | CloudTrail data events and S3 access logs for the files bucket, if enabled (check `infra/modules/storage`)                |
| Messages sent                          | `message_log` (one row per message, with the gateway's status)                                                            |

A cross-school leak (one school seeing another's data) is the most serious kind: every school table has row-level
security and a leak test, so treat one as a product defect affecting every school until proven otherwise.

## Telling people

**LAWYER: this whole section needs your wording and your time limits.** What we know from the product requirements
is only that a runbook must exist (CMP-4). We have not written any legal deadline, any form, or the regulator's
address into this document, because we are not able to state them correctly.

Fill in before go-live:

| Notice                                                 | Owed by                 | To whom                         | Time limit, counted from when | Form and required contents |
| ------------------------------------------------------ | ----------------------- | ------------------------------- | ----------------------------- | -------------------------- |
| To the regulator (LAWYER: which body, and how)         | LAWYER                  | LAWYER                          | LAWYER                        | LAWYER                     |
| To each person affected (for a child, to whom?)        | LAWYER                  | LAWYER                          | LAWYER                        | LAWYER                     |
| From us to the school                                  | Us (contract)           | The school's grievance officer  | LAWYER / the school contract  | Template below             |
| CERT-In or any other body, if it applies               | LAWYER                  | LAWYER                          | LAWYER                        | LAWYER                     |

Our own working rule until those are filled in: **tell the affected school's grievance officer and admin as soon as
a breach is confirmed, the same day, by phone and then in writing**, and do not wait for the full investigation.
This is an internal target, not a statement of the law.

How to reach people from the product, without using the breached channel if that channel is the problem:

- A notice to every user of one school or all schools: platform console → Notices (shown as a banner in the app).
- A school's own circular to its parents: Communication → Compose (the school sends it; it costs the school nothing
  by push; SMS and WhatsApp are paid and need the guardian's consent, so use push and the in-app circular).
- Never include the leaked data itself in a notice.

### Our notice to a school (template)

> Subject: Personal data incident affecting [school name]
>
> What happened: [plain description]. When: [from]–[to], found on [date, time IST].
> Whose data and what: [e.g. names and phone numbers of the guardians of N students in classes …].
> What we have done: [containment]. What we are doing next: [investigation, fix, by when].
> What you may need to do: [e.g. tell the families concerned; ask staff to change passwords].
> Who to contact: [incident lead, phone, email]. We will write again by [time] with what we have learned.

## Afterwards

- Fix the cause; add a test that would have caught it (a leak test, for anything cross-school).
- Within a week: a written review (what happened, timeline, what was affected, what was told to whom and when, what
  changes). Keep it with the incident record.
- LAWYER: how long incident records must be kept, and whether a register of breaches is required.

## Incident record (copy for each incident)

```
Incident id:
Learned of it (date, time IST), from whom:
Incident lead:
Schools affected:
Data and people affected (kinds of data, how many people, children included?):
Period of exposure:
Seen / copied / changed / lost / unavailable:
Containment steps, with times:
Legal called (time), advice:
School told (who, how, time):
Regulator told (time, reference):          [only on legal advice]
People told (how, time):                   [only on legal advice]
Cause:
Fix and test added:
Review written (date):
```
