# Parent app redesign (native app, parent side): Design

Date: 11 Dec 2026. Owner request: "redesign the parent app, only parent app … build the same; if any screens are
missing in the designs, build them accordingly". Owner answer: **phone app only**, go ahead.

## Source

Stitch HTML exports in `../stitch_school_management_app_redesign/<screen>/code.html` (outside the repo). There are 11
screens:

- sign_in_choose_role, sign_in_mobile_number
- home_dashboard, attendance, apply_leave
- learning (homework), timetable, marks
- fees, inbox, profile_settings

Each file holds its Tailwind config (tokens) and markup. It is a phone layout (max-w-md), light theme only.

## Goals

- **Match the designs.** The parent side of `apps/mobile` looks like the designs: layout, colours, type, cards, header
  and bottom bar. Data, behaviour, permissions, offline handling and deep links stay as they are today.
- **Fill the gaps.** Every parent screen and sheet with no design is rebuilt in the same visual language, so nothing
  parent-facing keeps the old look.
- **Keep the languages.** Hindi, Kannada and Telugu work as now, with every new string in en/hi/kn/te.

## Non-goals

- The web parent portal (`src/pages/parent`) is unchanged.
- Staff, principal and sales-executive screens are unchanged.
- No new features or API changes. Where a design shows something the API doesn't provide, leave it out or use
  what exists, and list it in the lane report. Examples: a student photo, or a "term attendance" figure the server
  lacks.
- No dark theme. The exports carry dark tokens, but every screen is light.

## Anti-goals (a failure even if it looks right)

- A parent loses a flow that works today: pay fees, receipts, apply leave, reply to a teacher, raise a query, book a PTM,
  the inbox calendar, privacy consent, switching child, language, unlock, notification taps opening the right screen.
- Indic text renders as boxes or is clipped. Accessibility regresses: 48 dp targets, TalkBack labels, 200% font.
- Staff screens change colour or font by accident.
- Tests are deleted or weakened to make the redesign pass.

## Decisions (owner)

1. Phone app only.

## Decisions (main session's calls; the owner can overrule)

- **Scoped parent theme.** A new parent token set lives in the shared theme, and parent-only UI pieces sit beside
  the existing `src/ui` ones. `colors`/`roleAccent` for staff are untouched.
  - Tokens come from the export's `light-*` palette: primary `#543ABC`, secondary `#456805`/`#C5F183`, tertiary
    `#853F1F`/`#FFDBCE`, surfaces `#FDF8FF`…, error `#BA1A1A`.
  - Radii are 8/12/16/20/24/28. Spacing is gutter 4/8/12/16/20, section 24 and page margin 20.
  - Type scale: display/headline/title/body/label/mono.
- **Fonts.**
  - Afacad Flux for display/headline, Instrument Sans for title/body/label, Spline Sans Mono for mono. They come
    through `@expo-google-fonts/*` and are pinned (stated reason: the redesign).
  - Devanagari/Kannada/Telugu keep their Noto faces, as `Text` does today.
  - If a family isn't on `@expo-google-fonts`, keep Plus Jakarta Sans for that role and say so.
- **Icons.** Keep `lucide-react-native` and map each Material Symbol in the designs to its nearest Lucide icon. No
  icon font is added.
- **Background and "glass".**
  - The ambient background (four soft radial colour washes) is drawn with `react-native-svg` radial gradients
    (already a dependency).
  - Glass cards and the bottom bar are near-opaque white (0.86/0.92) with the soft violet shadow. No real blur:
    blur on Android is costly and uneven, and it would add a dependency.
- **Navigation.** The bottom bar has 4 tabs, as designed: Home, Learning, Fees, Inbox. It is a floating rounded bar.
  - Attendance stays a route but drops out of the bar. Home's attendance card opens it, and existing links and
    notification taps to it still work.
  - "More" is replaced by **Profile & settings**, opened from the avatar in the header. It covers children, language,
    unlock, privacy, sign out, link another school and the app version.
- **Common header** on the tab screens:
  - the child's avatar (initials when there is no photo);
  - a greeting, and the child switcher "Ananya · 6-B ▾";
  - an "Apply leave" icon button and a notifications bell with its count.
- **Sign-in screens.** "Choose role" and "mobile number" get the new design, and so does the code (OTP) step and
  school step, to match. These screens are shared, so staff see the new sign-in too. Staff screens after sign-in
  are unchanged.
- **Screens without a design** follow the nearest designed screen's patterns:
  - the circular/message/query detail screens, raise a query and the inbox calendar with PTM booking;
  - homework detail and reports;
  - the pay fees sheet and receipt;
  - day detail;
  - notifications;
  - privacy and consent;
  - the child switcher sheet;
  - link another school.

## Build order (lanes)

1. **Lane P0, foundation.** Must merge first.
   - parent tokens, fonts, Text variants;
   - the parent UI kit: glass card, ambient screen, header, chips/pills, segmented tabs, list rows, buttons, sheet;
   - the 4-tab floating bar;
   - Profile & settings (replaces More);
   - the sign-in screens.
2. Then these run in parallel. Each owns its screens and their tests:
   - **P1** Home + Attendance + Apply leave + day detail + notifications;
   - **P2** Learning (homework + detail, timetable, marks, reports);
   - **P3** Fees + pay + receipt;
   - **P4** Inbox (circulars, messages, queries, calendar/PTM, details).
3. Each lane is reviewed independently before merge.
4. Then a full mobile test run and a staging APK for the owner's phone check.

## Testing

- **Existing tests.** The mobile Jest suites for parent screens keep passing. Where markup moved, update the
  queries, not the assertions about behaviour.
- **New tests per lane:**
  - the tab bar shows 4 tabs and Attendance is still reachable;
  - Profile has every item More had;
  - the header's switcher, leave and bell work;
  - Indic text uses the Noto faces;
  - 200% font doesn't clip the header or tab bar (layout assertions where feasible).
- **Owner phone check** on the staging APK, against the Stitch exports side by side.

## Left to the builder

The component API and file names, follow existing `src/ui` patterns. Also the exact Lucide mapping. And how to
express each design detail in React Native (shadows via elevation and shadow props, etc.).
