import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import { formatDateLong, parseISODate } from '@shared/format'
import type { ApiRollcall } from '@shared/hostel-rollcall'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { BedLookup, BuildingCard } from '../../../src/components/hostel/HostelHome'
import { usePendingWrites } from '../../../src/data/staff/attendance'
import { useMyHostel, useRollcalls, useServerClock } from '../../../src/data/staff/hostel'
import { useT } from '../../../src/i18n'
import { markFirstScreen } from '../../../src/reporting'
import { usePrefs } from '../../../src/store/prefs'
import { EmptyState, Screen, Text } from '../../../src/ui'

// Hostel (the warden's first tab): tonight's roll call for each of their buildings, and the bed lookup. Tonight is
// nightOf on the server's clock, so between midnight and 6 am it is still last night's roll call.
export default function HostelHomeScreen() {
  const n = useT('native')
  const shell = useT('shell')
  const lang = usePrefs((s) => s.language)
  const clock = useServerClock()
  const { me, buildingIds, summary, buildings } = useMyHostel(clock.night)
  const lists = useRollcalls(buildingIds, clock.night)
  const pending = usePendingWrites()
  const rollcalls = lists.map((q) => q.data).filter((d): d is ApiRollcall => Boolean(d))
  const ready = me.isSuccess
  useEffect(() => {
    if (ready) markFirstScreen()
  }, [ready])
  return (
    <Screen>
      <View style={styles.stack}>
        <View>
          <Text variant="title" accessibilityRole="header">
            {shell('nav.hostel')}
          </Text>
          <Text variant="body" tone="ink2">
            {n('hostel.nightOf', { date: formatDateLong(parseISODate(clock.night), { lang }) })}
          </Text>
        </View>
        <OutboxBanner />
        {me.isSuccess && !buildingIds.length ? (
          <EmptyState title={n('hostel.noBuildingsTitle')} description={n('hostel.noBuildings')} />
        ) : (
          <Loadable
            status={me.isPending ? 'pending' : summary.status}
            error={summary.error}
            retry={() => void summary.refetch()}
          >
            <View style={styles.stack}>
              {buildings.map((b) => (
                <BuildingCard
                  key={b.buildingId}
                  building={b}
                  night={clock.night}
                  pending={pending}
                  canEdit={clock.canEdit(clock.night)}
                />
              ))}
              <BedLookup rollcalls={rollcalls} />
            </View>
          </Loadable>
        )}
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
})
