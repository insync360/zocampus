// Loaders for the student lifecycle (Prompt 34): a student's history on the admin profile, and one certificate for
// its print page. The answers are kept as the API gave them, in the query cache (they are read by these two screens
// only, so there is no selector in '@/mock' and no zustand cache). In a mock session nothing is fetched.
//
// The fetch functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery } from '@tanstack/react-query'
import type { ApiCertificate, ApiStudentLifecycle } from '@shared/student-lifecycle'
import { ApiError } from '@/lib/api'
import { useDataSource } from '@/data/source'
import { fromQuery, READY, type Loader } from '@/data/loader'
import { apiIdOf } from '@/data/people/read'
import { lifecycleApi, type LifecycleApi } from './api'

export const lifecycleKeys = {
  all: ['lifecycle'] as const,
  student: (apiId: string) => ['lifecycle', 'student', apiId] as const,
  certificate: (id: string) => ['lifecycle', 'certificate', id] as const,
}

const refused = (error: unknown) => error instanceof ApiError && (error.status === 403 || error.status === 404)

/**
 * A student's history: events, every year's enrolments, certificates. Null for a student the API doesn't have or
 * won't show this role (403, 404), and for an id the app can't name to the API.
 */
export async function loadLifecycle(appId: string, api: LifecycleApi = lifecycleApi): Promise<ApiStudentLifecycle | null> {
  const id = apiIdOf(appId)
  if (!id) return null
  try {
    return await api.lifecycle(id)
  } catch (error) {
    if (refused(error)) return null
    throw error
  }
}

/** A certificate as it was issued (its frozen data). Null when there is none, or the role may not read it. */
export async function loadCertificate(id: string, api: LifecycleApi = lifecycleApi): Promise<ApiCertificate | null> {
  try {
    return await api.certificate(id)
  } catch (error) {
    if (refused(error) || (error instanceof ApiError && error.status === 400)) return null
    throw error
  }
}

export interface LifecycleView {
  /** Undefined in a mock session and until the history has answered; null when the API has none to show. */
  data: ApiStudentLifecycle | null | undefined
  loading: boolean
  failed: boolean
  retry: () => void
}

/**
 * /admin/students/:id, without holding the page: the status pill, the lifecycle actions and the History section fill
 * in when the history arrives. `enabled`: once the profile's own loader has placed the student.
 */
export function useStudentLifecycle(appId: string, enabled = true): LifecycleView {
  const source = useDataSource()
  const apiId = enabled ? apiIdOf(appId) : undefined
  const query = useQuery({
    queryKey: lifecycleKeys.student(apiId ?? appId),
    queryFn: () => loadLifecycle(appId),
    enabled: source === 'api' && Boolean(apiId),
  })
  if (source !== 'api') return { data: undefined, loading: false, failed: false, retry: () => undefined }
  return { data: query.data, loading: Boolean(apiId) && query.isPending, failed: query.isError && query.data === undefined, retry: () => void query.refetch() }
}

/** /print/certificate/:id in an API session: gates the page, then hands it the certificate (null: nothing to print). */
export function useCertificateLoader(id: string): { loader: Loader; certificate: ApiCertificate | null } {
  const source = useDataSource()
  const query = useQuery({ queryKey: lifecycleKeys.certificate(id), queryFn: () => loadCertificate(id), enabled: source === 'api' && Boolean(id) })
  if (source !== 'api') return { loader: READY, certificate: null }
  return { loader: fromQuery(query), certificate: query.data ?? null }
}
