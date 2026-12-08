// The link waiting to be opened: from a tapped notification (src/notificationTaps.ts) or a school web link
// (src/webLinks.ts). The parent and staff shells take it once the session is ready; sign-out clears it
// (app/_layout.tsx), so it can never open under the next person.
import { create } from 'zustand'

/** Where a waiting link came from, when it is a school web link (a notification tap has neither). */
export interface WebLinkSource {
  /** The school the link's host names (lowercase). */
  school: string
  /** The link itself, for the browser when the app can't show it. */
  url: string
}

export interface PendingLink {
  /** The app path to open (e.g. "/parent/fees?child=<id>"). */
  link: string | null
  school: string | null
  url: string | null
  /** An https link that isn't a school's: the root layout opens it in an in-app browser tab (src/webLinks.ts). */
  browse: string | null
  set(link: string | null, from?: WebLinkSource): void
}

export const usePendingLink = create<PendingLink>()((set) => ({
  link: null,
  school: null,
  url: null,
  browse: null,
  set: (link, from) =>
    set({ link, school: link ? (from?.school ?? null) : null, url: link ? (from?.url ?? null) : null }),
}))
