# School OS — UI demo

One app. One school. Everything in one place.

School OS runs the day-to-day operation of an Indian K-12 school: a parent portal, a staff portal and an admin
console in one codebase, sharing one app shell. **This repository is the UI only.** There is no backend, no auth
and no API calls: every screen is fully clickable and runs on mock data held in memory.

The demo school is **Aarambh Public School**, Bengaluru (CBSE, 2026-27). The clock is fixed at **Thursday
10 September 2026, 1:10 PM**, so every screen tells the same story on every machine.

## Run it

```bash
npm install
npm run dev -- --port 5199     # dev server (5173 is often taken)
npm run build                  # typecheck (tsc -b) + production build
npm run typecheck              # tsc -b only
npm run preview                # serve the production build
```

Open http://localhost:5199 — it lands on `/switch`, the role switcher.

Designed for a **1280–1440px laptop**. Phones and tablets come in a later phase.

## Signing in

There is no authentication. `/switch` signs you in as one of six demo users:

| Role | User | Lands on |
|---|---|---|
| Parent | Suresh Sharma (Rahul 10-A, Ananya 6-B) | `/parent` |
| Teacher | Priya Sharma (Maths, class teacher 10-A) | `/staff` |
| Principal | Meera Nair | `/staff` |
| Admin | Ramesh Pai (office administrator) | `/admin` |
| Accountant | Shalini Kamath | `/admin/fees` |
| Non-teaching staff | Mary Thomas (school nurse) — "Also try" link | `/staff` |

**Switching roles is a development tool.** In `npm run dev` the switcher and the user menu's "Switch role" item are
always available. In a production build they appear only once the app has been opened with `?dev=1`
(`http://localhost:4173/?dev=1`), which is remembered for the browser tab; without it, a signed-in user who visits
`/switch` is sent back to their own home page.

Other routes that are not in any menu: `/styleguide` (the living design system) and `/i18n` (translation QA:
missing keys, placeholder errors, untranslated strings).

## Before a demo

- **Use a fresh browser profile, or clear site data.** The signed-in role, the chosen language and the switched-off
  modules are remembered in `localStorage`; a previous run's Kannada or a module left switched off will still be
  there.
- **A full page reload resets the data.** Everything you type, collect, mark or send lives in memory for the
  session. Walk each script with in-app navigation (the sidebar, buttons and links), not the browser's reload.
- **Print views open in the same tab.** Every Print button goes to a `/print/...` page with a Print and a Back
  button; Back returns to the screen you came from.
- Deliberate demo details: Ananya is absent today, Rahul owes ₹20,000 for Term 3 (due 15 Sep), two sections have
  no register yet (9-C and 3-B), and the Mid-term is still in marks entry, so parents see no Mid-term marks until
  the exam cell publishes it.

## The five demo scripts

### 1 — Parent (Suresh Sharma)

`/switch` → Parent → Home shows Rahul → switch to Ananya in the sidebar (she is absent today) → back to Rahul →
**Attendance** → Apply leave → **Learning** → tick a homework as done → **Fees** → Pay ₹20,000 → receipt → Home now
reads "All fees paid" → **Inbox** → open a circular → Calendar → book a PTM slot for Saturday.

### 2 — Teacher (Priya Sharma)

`/switch` → Teacher → Today (Priya is already checked in at 8:21 AM; the card offers Check out) →
**Mark attendance** for 10-A Period 6 using only the keyboard (↑ ↓ to move,
P/A/L/H/V to set, Enter for the next student), mark Rahul absent → Submit → Today shows the
"Attendance marked · 39/40" pill → **Class** → update Quadratic Equations to 100% → post homework →
**Marks** → fill five rows of the Mid-term → **Me** → apply for leave.

### 3 — Cross-role

Parent → Home shows "Marked absent" for Rahul and the homework Priya just posted → Principal → Today shows Priya's
leave in "Waiting for you" → Approve → **Academics** → filter "Behind schedule" → open 10-A Maths →
**Ask AI**: "Which class has the highest pending fees?"

### 4 — Console (Ramesh Pai, admin)

Dashboard → **Students** → open Rahul → Certificates → Bonafide → Print → back → **Attendance** → Today → mark an
unmarked section (9-C takes a head count) → **Timetable** → Substitutions → assign a free teacher →
**Communication** → Compose → send a circular to Class 10 → switch to Parent → Inbox shows it unread.

### 5 — Money and growth

**Accountant** → Fees → Counter → collect a Term 3 fee for a 9-B student → receipt → Day-end → Close day →
**Admin** → Admissions → drag a card to Admitted → admit the child → open the new student's profile →
**Settings** → Modules → switch Transport off → the parent's Home no longer shows the Bus tile.

## Languages

The parent and staff portals are translated into **English, हिन्दी and ಕನ್ನಡ** (user menu → Language). The admin
console stays in English. The choice is remembered per user, and a parent starts in the language on their guardian
record.

> **The Hindi and Kannada strings were written by machine translation and still need a native speaker's review**
> before this is shown to a school. `/i18n` lists every key, so a reviewer can work through them there. Data values
> (names, subjects, circular titles, fee heads) stay as they were written, in English.

## How the code is organised

| Path | Contents |
|---|---|
| `src/mock/` | Every fixture and selector. Fixed seeds, so each reload is identical. |
| `src/store/` | zustand: the session (role, child, language, modules) and the mutable data for this session. |
| `src/components/app/` | The shared components, all demonstrated on `/styleguide`. |
| `src/components/shell/` | Sidebar, top bar, search, notifications; `nav.ts` is the single source of the menus. |
| `src/pages/` | One folder per portal: `parent/`, `staff/`, `admin/`, plus `print/`, `styleguide/`, `switch/`. |
| `src/i18n/`, `src/locales/` | The translation helper and the English, Hindi and Kannada strings. |

`CLAUDE.md` holds the full design system, the mock-school facts every screen relies on, and the build log.
