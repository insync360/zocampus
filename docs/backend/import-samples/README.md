# Trying data imports locally (Prompt 10)

Sample sheets for the Import dialog on `/admin/students`, and how to run the app against the API to use them. The API
side is described in `server/README.md` ("Data imports").

## The samples

`students-1200-with-errors.csv` and `.xlsx` (the same rows): 1,200 students for the demo school's four sections (10-A,
9-B, 8-A, 6-B), each with a father and a mother, admission numbers `PLT-2026-0001` … and mobiles `96…` that don't clash
with the demo's records. Every row is valid except these ten, so the dry run must report exactly them (a test checks
this: `scripts/imports/__tests__/sample.test.ts`):

| Row | Problem |
| --- | --- |
| 15 | date of birth 31/02/2014 is not a real date |
| 120 | class 11-A is not set up |
| 245 | father's mobile 98450 is too short |
| 380 | gender X is not M, F or O |
| 511, 512 | the same admission number on both rows |
| 700 | the student's name is missing |
| 899 | Excel shortened the father's mobile (9.84502E+09) |
| 1024 | date 12/25/2013 is month-first |
| 1150 | APAAR ID 12345 is not 12 digits |

So: 1,190 valid, 10 need fixing. Fixing those rows in the file and checking again gives 1,200 valid.

For another school (Pilot School One on staging, say), make a sheet for its own sections:

```sh
npx tsx scripts/imports/make-sample.ts --rows 1200 --sections 1-A,1-B,2-A --format xlsx --out pilot-students.xlsx
```

It prints the rows it broke on purpose (the same row numbers when there are enough rows).

## Running it

From the repo root (this worktree's `.env` uses the API port 3010 and the databases `school_os_p10`; the main
checkout's defaults are port 3000 and `school_os`):

```sh
npm run db:up                         # Postgres in Docker, if it isn't running
npm run db:migrate                    # applies 0010_imports and creates the import-batch job queue
npm run db:seed                       # the demo school (Aarambh) and its sign-ins
npm run server:dev                    # the API on PORT from .env (3010 here)
API_PORT=3010 npm run dev -- --port 5199
```

Open `http://localhost:5199/sign-in?school=aarambh` and sign in as the office administrator, **Ramesh Pai**
(`ramesh.pai@aarambh.edu.in`, password `DEMO_STAFF_PASSWORD` from `.env`: `demo-staff-local-only`). On
**Students → Import from Excel**: Download the template, then drop `students-1200-with-errors.csv` (or `.xlsx`).

- **Upload** reads the file and shows its rows and columns. Files over 64 KB (this one) are read by the background job;
  the button shows the progress.
- **Match columns** starts from the guess made from the header names; change any field, or choose "Don't import".
- **Preview** shows 1,190 valid and 10 need fixing; "Show only rows that need fixing" lists rows 15, 120, 245, 380, 511,
  512, 700, 899, 1024 and 1150 with their problems, and "Download report" saves the CSV report.
- **Import 1,190** commits them in one go (the job, about 5 to 10 s here) and offers **Undo** in the toast. The next time
  the dialog opens, the Upload step says what the last import was and offers "Undo it" while nothing depends on it.
  Add an office note to one of the imported students, or edit one, and the dialog says why it can't be undone any more.

**Staff → Import from Excel** (an API session with `hr.edit`: Ramesh, or Shalini Kamath the accountant,
`shalini.kamath@aarambh.edu.in`) works the same way with the staff template.

A dev-switcher session (`/switch`) still shows the demo's sample-file dialog on Students, unchanged, and no Import
button on Staff.

## Opening fee balances (Prompt 16)

`opening-balances-with-errors.csv`: seven rows for the demo school (admission number, name, balance, as of, note).
Rows 2–4 are good: Devika Kurup owes ₹4,500 from 2025-26, Teja Chowdary has a ₹1,200 advance ("1,200 Cr"), Nikhil
Acharya owes ₹2,500. The rest are deliberate errors (a test checks this:
`scripts/imports/__tests__/opening-sample.test.ts`):

| Row | Problem                                                               |
| --- | --------------------------------------------------------------------- |
| 5   | the name (Karthik Rao) isn't the student's on file (Karthik Kulkarni) |
| 6   | no student with admission number APS-2015-9999                        |
| 7   | a ₹0 balance                                                          |
| 8   | as of 31/12/2026, after today                                         |

Sign in as the accountant, **Shalini Kamath** (the same demo password), open **Fees → Structure → Import opening
balances** and drop the file: the preview shows 3 valid and 4 to fix, and the report lists rows 5–8. **Import 3** writes
three `opening_balance` ledger entries (no receipts); **Undo** writes three reversals (the ledger keeps both) and is
refused once any of those students' accounts has a later entry.
