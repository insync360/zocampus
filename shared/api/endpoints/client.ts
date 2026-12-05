// What an endpoint factory needs from a client: the five verbs of the shared core (shared/api/client.ts). The app's
// `api` is an ApiCore; the web's ApiClient wraps the same core (plus its file download), so both fit.
import type { ApiCore } from '../client'

export type EndpointClient = Pick<ApiCore, 'get' | 'post' | 'put' | 'patch' | 'delete'>
