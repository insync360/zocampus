# www.zocampus.in

The landing page: plain HTML, CSS and one small script, no build step. Spec:
`docs/superpowers/specs/2026-12-03-landing-page-design.md`. AWS: `infra/envs/website` (its own bucket, CloudFront
distribution `EN33PQVHOF0OE`, certificate and `www` records; separate from the app).

- **Check:** `npx vitest run scripts/website` (school-address rule, WhatsApp links, no outside requests, no claims of
  things the product does not do yet, CSP kept equal to the header in `infra/envs/website/main.tf`).
- **Preview:** `python -m http.server 5310` in this folder.
- **Publish** (Git Bash, `AWS_PROFILE=zocampus`): upload changed files with an explicit type (the Windows CLI can
  guess `text/plain` for `.js`, which breaks the module): `index.html`, `privacy.html`, `delete-data.html`,
  `styles.css`, `site.js` with
  `--cache-control no-cache`; images and fonts with `public, max-age=604800`. Then
  `MSYS_NO_PATHCONV=1 aws cloudfront create-invalidation --distribution-id EN33PQVHOF0OE --paths '/*'` if an asset
  kept its name.
- **Honesty rule:** no school names, logos, quotes, counts or ratings until a school agrees in writing.
