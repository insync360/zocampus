import { useLocalSearchParams } from 'expo-router'
import { Loadable } from '../../../../src/components/Loadable'
import { RollcallBoard } from '../../../../src/components/hostel/RollcallBoard'
import { useRollcall, useServerClock } from '../../../../src/data/staff/hostel'
import { useMe } from '../../../../src/data/me'
import { useT } from '../../../../src/i18n'
import { EmptyState, Screen } from '../../../../src/ui'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

// /(staff)/hostel/rollcall/<buildingId>?night=YYYY-MM-DD: one building's roll call (no night: tonight, by nightOf on
// the server's clock). Marks change only for a building this person is warden of, until 06:00 IST next morning.
export default function RollcallScreen() {
  const params = useLocalSearchParams<{ buildingId?: string; night?: string }>()
  const n = useT('native')
  const me = useMe()
  const clock = useServerClock()
  const night = params.night && ISO_DATE.test(params.night) ? params.night : clock.night
  const buildingId = params.buildingId ?? ''
  const rollcall = useRollcall(buildingId || undefined, night)
  const status = (rollcall.error as { status?: number } | null)?.status
  const mine = (me.data?.hostelBuildingIds ?? []).includes(buildingId)
  // Closed for sure: the server's read says so, or the server's clock (known only once /v1/me has loaded) is past 06:00.
  // Before /v1/me loads, canEdit is false too, but that must never drop the warden's unsent marks.
  const closed = rollcall.data?.wardenCanEdit === false || (!!me.data && !clock.canEdit(night))
  return (
    // The list scrolls itself (a building can have a few hundred boarders).
    <Screen scroll={false}>
      {!buildingId || status === 403 || status === 404 ? (
        <EmptyState title={n('hostel.notFoundTitle')} description={n('hostel.notFound')} />
      ) : (
        <Loadable status={rollcall.status} error={rollcall.error} retry={() => void rollcall.refetch()}>
          {rollcall.data ? (
            <RollcallBoard
              key={`${buildingId}:${night}`}
              data={rollcall.data}
              canEdit={mine && clock.canEdit(night)}
              nowMs={clock.nowMs}
              closed={closed}
            />
          ) : null}
        </Loadable>
      )}
    </Screen>
  )
}
