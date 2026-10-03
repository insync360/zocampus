// The data-source switch (Prompt 9): where the screens' data comes from.
//
//   'api'   a real session (signed in through the API): loaders fetch from the API into the client cache, and the
//           '@/mock' selectors read that cache for the modules that have moved (people, from Prompt 9).
//   'mock'  a dev-switcher session (the role switcher on /switch), or the env flag VITE_DATA_SOURCE=mock: everything
//           reads the mock store, as the UI-only build did, so demos keep working offline.
//
// Plain functions (not hooks) so the selectors in src/mock/index.ts can call them; useDataSource() is the hook form.
import { useSession } from '@/store/session'

export type DataSource = 'api' | 'mock'

/** VITE_DATA_SOURCE=mock pins every session to the mock (an offline demo build). */
const FORCED_MOCK = import.meta.env.VITE_DATA_SOURCE === 'mock'

export function dataSourceOf(source: 'mock' | 'server' | null, forcedMock = FORCED_MOCK): DataSource {
  return source === 'server' && !forcedMock ? 'api' : 'mock'
}

/** The current session's data source. */
export function dataSource(): DataSource {
  return dataSourceOf(useSession.getState().source)
}

export const isApiSource = () => dataSource() === 'api'

export function useDataSource(): DataSource {
  return dataSourceOf(useSession((s) => s.source))
}
