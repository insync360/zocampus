import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
// Before any screen renders: date names and <html lang> follow the signed-in user's language.
import '@/i18n'
import { registerServiceWorker } from '@/lib/pwa'
import { rememberSchoolParam } from '@/lib/api'
import { installSupportViewHandling } from '@/lib/supportView'
import { isDevMode } from '@/lib/dev'
import { refreshServerSession, useSession } from '@/store'
import { QueryClientProvider } from '@tanstack/react-query'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { installAttendanceQueue } from '@/data/attendance/offline'
import { installYearHeader } from '@/data/years/select'
import App from './App'
import { ErrorBoundary, Toaster } from '@/components/app'
import { TooltipProvider } from '@/components/ui/tooltip'

// App-shell caching for the installed app. Dev keeps its modules uncached so hot reload works.
if (import.meta.env.PROD) registerServiceWorker()

// Sign-in (Prompt 5): locally ?school= picks the school for this tab; then ask the API who is signed in. A demo
// session from the dev role switcher is left alone in development.
rememberSchoolParam()
// Prompt 33: a support view that ended (revoked, out of time) drops its session wherever the refusal arrives.
installSupportViewHandling()
// Prompt 9: loaded data belongs to one person in one school; a sign-out or role switch clears it.
clearCachesOnSessionChange()
// Prompt 34: the academic year being looked at travels with every request (X-Academic-Year), from the first one.
installYearHeader()
// Not on /support/enter: that page swaps its one-time code for the view first, then asks who is signed in.
// Not on /status: the public status page asks the API for the status and nothing else.
const bootPath = window.location.pathname
if (!(isDevMode() && useSession.getState().source === 'mock') && !bootPath.startsWith('/support/enter') && bootPath !== '/status') {
  void refreshServerSession()
}
// Prompt 13: attendance saved on this phone while offline is sent when the connection returns (and on every open).
installAttendanceQueue()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <TooltipProvider>
          {/* Last line of defence for screens outside the shell (role switcher, print pages, styleguide). */}
          <ErrorBoundary homeHref="/">
            <App />
          </ErrorBoundary>
          <Toaster />
        </TooltipProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
