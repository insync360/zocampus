// Calls for the student lifecycle API (Prompt 34): a student's history, withdrawing and reinstating them, and the
// transfer certificate. The contract is shared/student-lifecycle.ts; the server is
// server/src/routes/student-lifecycle.ts. Writes carry an Idempotency-Key and the CSRF header (src/lib/api.ts).
import type { ApiStudent } from '@shared/people'
import type { ApiCertificate, ApiStudentLifecycle, IssueCertificateBody, ReinstateBody, WithdrawBody } from '@shared/student-lifecycle'
import { api, type ApiClient } from '@/lib/api'

const enc = encodeURIComponent

export interface WithdrawResult {
  student: ApiStudent
  /** The transfer certificate issued in the same write, when one was asked for. */
  certificate: ApiCertificate | null
}

export function createLifecycleApi(client: ApiClient = api) {
  return {
    lifecycle: (studentId: string) => client.get<ApiStudentLifecycle>(`/v1/students/${enc(studentId)}/lifecycle`),
    withdraw: (studentId: string, body: WithdrawBody, idempotencyKey?: string) =>
      client.post<WithdrawResult>(`/v1/students/${enc(studentId)}/withdraw`, body, { idempotencyKey }),
    reinstate: (studentId: string, body: ReinstateBody, idempotencyKey?: string) =>
      client.post<{ student: ApiStudent }>(`/v1/students/${enc(studentId)}/reinstate`, body, { idempotencyKey }),
    /** A new certificate (201), or the one already issued for this leaving (200): the same number, a reprint. */
    issueCertificate: (studentId: string, body: IssueCertificateBody, idempotencyKey?: string) =>
      client.post<ApiCertificate>(`/v1/students/${enc(studentId)}/certificates`, body, { idempotencyKey }),
    certificate: (id: string) => client.get<ApiCertificate>(`/v1/certificates/${enc(id)}`),
  }
}

export type LifecycleApi = ReturnType<typeof createLifecycleApi>

export const lifecycleApi: LifecycleApi = createLifecycleApi()
