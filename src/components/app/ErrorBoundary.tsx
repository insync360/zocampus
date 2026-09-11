import { Component, type ErrorInfo, type ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { useT } from '@/i18n'
import { Button } from '@/components/ui/button'

/**
 * The generic error page: "Something went wrong" with Try again (re-renders the page) and a way home. AppShell wraps every
 * page in one, keyed by the path, so moving to another page also clears the error.
 */
export function ErrorFallback({ onRetry, homeHref }: { onRetry: () => void; homeHref?: string }) {
  const t = useT('ui')
  const c = useT('common')
  return (
    <div role="alert" className="flex flex-col items-center justify-center rounded-card border border-dashed border-line bg-paper px-6 py-16 text-center">
      <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-paper2 text-bad">
        <TriangleAlert className="size-6" aria-hidden />
      </div>
      <h2 className="text-lg font-bold text-ink">{t('error.title')}</h2>
      <p className="mt-1 max-w-sm text-sm text-ink3">{t('error.body')}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {homeHref && (
          <Button variant="outline" asChild>
            <a href={homeHref}>{t('error.home')}</a>
          </Button>
        )}
        <Button onClick={onRetry}>{c('retry')}</Button>
      </div>
    </div>
  )
}

interface ErrorBoundaryProps {
  children: ReactNode
  /** Where "Go to home" leads (the role's home). */
  homeHref?: string
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Mock app: no error reporting service, so the console is the log.
    console.error('School OS page error', error, info.componentStack)
  }

  render() {
    if (this.state.error) return <ErrorFallback homeHref={this.props.homeHref} onRetry={() => this.setState({ error: null })} />
    return this.props.children
  }
}
