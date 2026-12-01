// "Write with AI" (shared/circular-draft.ts): a title and body for the Compose form. An API session asks the server; a
// dev-switcher session is the demo school and uses the sample writer in the browser.
import { useCallback } from 'react'
import { sampleCircularDraft, type CircularDraft, type CircularDraftRequest } from '@shared/circular-draft'
import { useDataSource } from '@/data/source'
import { school, TODAY_ISO } from '@/mock'
import { commsApi } from './api'

export function useDraftCircular(): (request: CircularDraftRequest) => Promise<CircularDraft> {
  const source = useDataSource()
  return useCallback(
    async (request) =>
      source === 'api' ? commsApi.draft(request) : sampleCircularDraft(request, { schoolName: school.name, todayISO: TODAY_ISO }),
    [source],
  )
}
