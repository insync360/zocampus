// Every address the system opens the app with passes here before the router (Expo Router's native intent). School web
// links (https://<school>.zocampus.in/...) are not router paths: they wait in usePendingLink with their school
// (src/webLinks.ts) and the signed-in shell opens them once the session is ready, exactly like a notification tap.
// A cold start goes through the launch gate ('/'); a link while the app is open leaves the screen as it is (null).
// Anything else (the app's own scheme) goes to the router unchanged.
import { acceptWebLink } from '../src/webLinks'

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  if (!acceptWebLink(path)) return path
  return initial ? '/' : null
}
