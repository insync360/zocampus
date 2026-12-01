// What the installed app is called and where it lives (Prompt 38). One place: the web app manifest, the service
// worker's fallback notification title, the Android (Trusted Web Activity) project, Digital Asset Links, the Play
// listing and the install prompts all read these values, so the store name and the home-screen name can't drift.
//
// The screens still say "School OS" until the rename task (dec-brand) lands; these are the new surfaces only.
// Changing packageId after the first Play release is not possible (a new id is a new app), so settle it before
// uploading anything.

export const APP_IDENTITY = {
  /** Under the home-screen icon, in the install dialog, and the Play listing title (30 characters at most). */
  name: 'Zocampus',
  /** Where space is tight (12 characters at most, or launchers cut it). */
  shortName: 'Zocampus',
  description: 'Attendance, homework, marks, fees and school notices for parents and school staff.',
  /** The Android application id. Reverse of the product domain; permanent once published. */
  packageId: 'in.zocampus.app',
  /** Schools live at <school>.<baseDomain>. */
  baseDomain: 'zocampus.in',
  /**
   * The label of the address the Play app opens: app.<baseDomain>. "app" is a reserved name (shared/onboarding.ts),
   * so the server treats it as the root address (the parent's school picker), and the wildcard certificate and
   * CloudFront alias already cover it.
   */
  appLabel: 'app',
  /**
   * False until the app is live on Google Play. True: the manifest names the Play app as the preferred install, and
   * the install prompt on Android opens the Play listing instead of the browser's "Add to Home screen".
   * Switching it on before the listing is public would leave Android users with nothing to install.
   */
  playStoreLive: false,
  /** The brand colour: the splash screen's and the task switcher's bar, and the address bar before sign-in. */
  themeColor: '#4338CA',
  /** paper2: the splash screen behind the icon. */
  backgroundColor: '#F4F6FB',
  /** PLACEHOLDER until the owner publishes the policy (docs/backend/play-store.md, "What the owner does"). */
  privacyPolicyUrl: 'https://zocampus.in/privacy.html',
  supportEmail: 'support@zocampus.in',
} as const

type Widen<T> = T extends string ? string : T extends boolean ? boolean : T
export type AppIdentity = { readonly [K in keyof typeof APP_IDENTITY]: Widen<(typeof APP_IDENTITY)[K]> }

/**
 * The test app: another app, with its own signing key, that opens staging. It is never on Google Play, and only
 * staging's copy of assetlinks.json trusts it (scripts/deploy/publish-app.sh).
 */
export const STAGING_APP_IDENTITY: AppIdentity = {
  ...APP_IDENTITY,
  name: 'Zocampus Test',
  shortName: 'Zocampus QA',
  packageId: 'in.zocampus.app.staging',
  baseDomain: 'staging.zocampus.in',
}

/** The host the Play app opens. */
export function appHost(identity: Pick<AppIdentity, 'appLabel' | 'baseDomain'> = APP_IDENTITY): string {
  return `${identity.appLabel}.${identity.baseDomain}`
}

/** The Play listing. */
export function playStoreUrl(identity: Pick<AppIdentity, 'packageId'> = APP_IDENTITY): string {
  return `https://play.google.com/store/apps/details?id=${identity.packageId}`
}
