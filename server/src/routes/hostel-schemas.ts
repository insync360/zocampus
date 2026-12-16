// Request schemas for /v1/hostel that are the server's own (path params). The bodies are the shared ones in
// shared/hostel.ts, so the website checks a form with the same rules.
import { z } from 'zod'

export const byId = z.object({ id: z.uuid() })
