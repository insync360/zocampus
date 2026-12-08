import type { Dict } from '../types'

/**
 * Native app screens that live only in the app (Phase 4 onwards). `admissions.consent` is the consent question a
 * field visitor reads to the parent before the child's photo; its version is CONSENT_VERSION in
 * shared/admissions-field.ts, so a change to this wording needs a new version there.
 */
export default {
  'admissions.consent':
    "To show the school that I visited you today, I'd like to take one photo of your child. It is seen only by the school's admissions team. If your child does not join the school, the photo is deleted after the admissions season, and your details within a year after that. Is that all right?",
} satisfies Dict
