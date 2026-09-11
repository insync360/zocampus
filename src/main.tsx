import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
// Before any screen renders: date names and <html lang> follow the signed-in user's language.
import '@/i18n'
import App from './App'
import { ErrorBoundary, Toaster } from '@/components/app'
import { TooltipProvider } from '@/components/ui/tooltip'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <TooltipProvider>
        {/* Last line of defence for screens outside the shell (role switcher, print pages, styleguide). */}
        <ErrorBoundary homeHref="/switch">
          <App />
        </ErrorBoundary>
        <Toaster />
      </TooltipProvider>
    </BrowserRouter>
  </StrictMode>,
)
