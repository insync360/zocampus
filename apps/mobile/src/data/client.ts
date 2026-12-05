// The typed endpoint factories (shared/api/endpoints, the same ones the web uses), built once on the app's client.
// Screens and the hooks in src/data call these, never `api.get('/v1/...')` with a path of their own.
import { createCommsApi } from '@shared/api/endpoints/comms'
import { createExamsApi } from '@shared/api/endpoints/exams'
import { createFeesApi } from '@shared/api/endpoints/fees'
import { createLearningApi } from '@shared/api/endpoints/learning'
import { createNotificationsApi } from '@shared/api/endpoints/notifications'
import { createOfficeApi } from '@shared/api/endpoints/office'
import { createPeopleApi } from '@shared/api/endpoints/people'
import { createPrivacyApi } from '@shared/api/endpoints/privacy'
import { createThreadsApi } from '@shared/api/endpoints/threads'
import { createTimetableApi } from '@shared/api/endpoints/timetable'
import { api } from '../api/client'

export const officeApi = createOfficeApi(api)
export const feesApi = createFeesApi(api)
export const commsApi = createCommsApi(api)
export const learningApi = createLearningApi(api)
export const threadsApi = createThreadsApi(api)
export const examsApi = createExamsApi(api)
export const timetableApi = createTimetableApi(api)
export const privacyApi = createPrivacyApi(api)
export const notificationsApi = createNotificationsApi(api)
export const peopleApi = createPeopleApi(api)
