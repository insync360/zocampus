// Sentry end to end through the real SDK (source module).
import { describeSentry } from './sentry-scenario'

describeSentry('Sentry (source)', async () => (await import('../lib/sentry')).createErrorReporter)
