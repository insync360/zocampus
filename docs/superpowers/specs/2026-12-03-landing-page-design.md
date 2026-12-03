# Landing page at www.zocampus.in: design

Status: **approved by the owner, 3 Dec 2026** (WhatsApp +91 94945 48054; D-U-N-S 306929358 may be shown).

## Intent

Principals and school owners who don't use ZoCampus yet land on www.zocampus.in, trust what they see, and start a
WhatsApp chat with the team. Three schools have paid and are waiting to go live; they have not yet agreed to be named.

## Decided by the owner (3 Dec 2026)

- The landing page is **www.zocampus.in**.
- Everyone at a school (parents, teachers, principals, owners, office staff) signs in at their **school's own
  address**, e.g. `parul.zocampus.in`. The page sends people there; it has no sign-in of its own.
- The main action is **WhatsApp**.
- **Honest facts only.** No school names, logos, quotes, user counts or ratings until a school agrees.
- Approach **A**: a separate small static website (Claude's recommendation; the owner did not object).

## Goals

1. Load fast on a phone over mobile data; read well on a laptop.
2. Show what ZoCampus does with real screens from the demo school (invented people only).
3. Earn trust with checkable facts: ZoCollab Private Limited, Tirupati, Andhra Pradesh; D-U-N-S registered; data in
   India (AWS Mumbai); each school's data kept apart; English, Hindi and Kannada; Android app coming to Google Play.
4. One clear action, repeated: "Chat on WhatsApp", with a ready message ("Hi, I'd like a demo of ZoCampus for my
   school").
5. "Sign in to your school": the visitor types their school's address label and goes to `<label>.zocampus.in`, using
   the same rule for valid labels as the app.
6. Serve as the website Google Play and Search Console know, with room for the privacy policy page.

## Not in this work

- The privacy policy text (the owner's lawyer writes it; the page links to it once it exists).
- Prices on the page (the owner can add them later).
- Changing what the bare `zocampus.in` shows. Today it opens the app's school finder; redirecting it to www is a
  separate production change to decide later.
- Contact email, until `support@zocampus.in` works (Zoho, in progress).

## Must not happen

- Invented proof of any kind, or anything presented as a real school, person or review.
- Any effect on the app or its releases: the site has its own storage, deploy and AWS web address.
- Tracking or analytics scripts, cookies or ads.

## Approaches

| | Trade-off |
|---|---|
| **A. Separate static website** (chosen) | Fastest, best for search, deploys on its own, can't break the app. Needs a new bucket and CloudFront distribution for `www` (a production change, shown to the owner first) |
| B. A page inside the React app | No new AWS pieces, but loads the whole app first and ships only with app releases |
| C. A website builder (Framer, Webflow) | Easy for the owner to edit, but a new paid vendor and account outside the repo |

## How (Claude's calls)

- Plain HTML and CSS in `apps/website/`, no framework and no build step; a few lines of script for the school-address
  box only. Brand blue `#261CC1` and the owner's logo (the traced vector in `scripts/pwa/brand/`); Plus Jakarta Sans.
- Sections: header (logo, Sign in, WhatsApp) → headline and phone screenshot → what each person gets (parents,
  teachers, principal and office) → screens → trust facts → how going live works (setup, training, go-live) → WhatsApp
  call to action → footer (company, location, links).
- Screenshots retaken from the demo school after the rename, so no old name appears.
- AWS: a private S3 bucket and its own CloudFront distribution with `www.zocampus.in` as its name and its own
  certificate, in Terraform beside the shared DNS; a `www` record in the zone. To be confirmed in a plan before
  anything is applied: CloudFront must accept `www` on the new distribution while `*.zocampus.in` stays on the app's.
- Checks: every link and the school-address box tested; Lighthouse on phone; page checked in Chrome at phone and
  laptop sizes.

## Needed from the owner

- The WhatsApp number (it will be public on the page).
- Optional: the D-U-N-S number to show (it is already public on Play once the listing exists).
- Approval of the production plan for `www` before it is applied.
