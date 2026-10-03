// The handover on the school's side (Prompt 11; PLAT-6): the go-live checklist the platform team ticks, and the admin's
// "Sign off and go live". The contract is shared/handover.ts; the server is server/src/routes/handover.ts.
import type { HandoverView, SignOffResponse } from '@shared/handover'
import { api } from './api'

export const handoverApi = {
  view: () => api.get<HandoverView>('/v1/handover'),
  signOff: (confirmName: string, idempotencyKey?: string) =>
    api.post<SignOffResponse>('/v1/handover/sign-off', { confirmName }, { idempotencyKey }),
}
