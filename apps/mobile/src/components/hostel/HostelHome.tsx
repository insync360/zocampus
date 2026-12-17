// The warden's Hostel tab: their buildings with tonight's roll call status, and a lookup that finds a boarder by name,
// room or bed across those buildings (for a parent's call at night: who sleeps where, and their guardian's number).
import { useRouter, type Href } from 'expo-router'
import { useMemo, useState } from 'react'
import { Linking, Pressable, StyleSheet, View } from 'react-native'
import type { ApiRollcall, ApiRollcallBuildingSummary } from '@shared/hostel-rollcall'
import type { OutboxItem } from '@shared/outbox'
import { rollcallTarget } from '../../data/staff/hostelView'
import { telUrl } from '../../data/staff/students'
import { useT } from '../../i18n'
import { colors, radii, sizes } from '../../theme'
import { Button, Card, Text, TextField } from '../../ui'
import { Pill } from '../Pill'
import { markWord } from './BoarderRow'

const STATUS_TONE = { not_taken: 'bad', open: 'warn', submitted: 'good' } as const

export function BuildingCard({
  building,
  night,
  pending,
  canEdit,
}: {
  building: ApiRollcallBuildingSummary
  night: string
  pending: readonly OutboxItem[]
  canEdit: boolean
}) {
  const n = useT('native')
  const router = useRouter()
  const waiting = pending.some((i) => i.kind === 'rollcall' && i.target === rollcallTarget(building.buildingId, night))
  const c = building.counts
  const line = [
    `${n('hostel.mark.present')} ${c.present}`,
    `${n('hostel.mark.absent')} ${c.absent}`,
    c.onLeave ? `${n('hostel.mark.on_leave')} ${c.onLeave}` : '',
    c.away ? `${n('hostel.mark.away')} ${c.away}` : '',
    `${n('hostel.mark.unmarked')} ${c.unmarked}`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Text variant="heading" style={styles.grow}>
          {building.buildingName}
        </Text>
        <Pill tone={STATUS_TONE[building.status]}>{n(`hostel.status.${building.status}`)}</Pill>
      </View>
      <Text variant="body" tone="ink2">
        {`${n('hostel.boarders', { count: c.boarders })} · ${line}`}
      </Text>
      {waiting ? <Pill tone="warn">{n('hostel.notSentYet')}</Pill> : null}
      <Button
        tone={building.status === 'submitted' || !canEdit ? 'secondary' : 'primary'}
        label={canEdit ? n('hostel.takeRollcall') : n('hostel.viewRollcall')}
        accessibilityHint={building.buildingName}
        onPress={() =>
          router.push({
            pathname: '/(staff)/hostel/rollcall/[buildingId]',
            params: { buildingId: building.buildingId, night },
          } as unknown as Href)
        }
      />
    </Card>
  )
}

/** Finds boarders by name, room or bed in the lists already loaded for the warden's buildings. */
export function BedLookup({ rollcalls }: { rollcalls: readonly ApiRollcall[] }) {
  const n = useT('native')
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const hits = useMemo(() => {
    if (!q) return []
    const out: { building: string; floor: string; b: ApiRollcall['floors'][number]['boarders'][number] }[] = []
    for (const r of rollcalls)
      for (const f of r.floors)
        for (const b of f.boarders) {
          const room = b.roomNumber.toLowerCase()
          const bed = `${room}-${b.bedLabel.toLowerCase()}`
          if (b.name.toLowerCase().includes(q) || room === q || bed.startsWith(q) || b.bedLabel.toLowerCase() === q)
            out.push({ building: r.buildingName, floor: f.name, b })
        }
    return out.slice(0, 20)
  }, [rollcalls, q])
  return (
    <View style={styles.lookup}>
      <TextField
        label={n('hostel.search')}
        hint={n('hostel.searchHint')}
        value={query}
        onChangeText={setQuery}
        autoCapitalize="none"
      />
      {q && !hits.length ? (
        <Text variant="body" tone="ink2">
          {n('hostel.searchEmpty', { q: query.trim() })}
        </Text>
      ) : null}
      {hits.map(({ building, floor, b }) => {
        const tel = b.guardian ? telUrl(b.guardian.phone) : null
        return (
          <Card key={b.studentId} style={styles.card}>
            <Text variant="body" weight="semibold">
              {b.name}
            </Text>
            <Text variant="caption" tone="ink2">
              {[
                b.classLabel,
                building,
                floor,
                n('hostel.roomBed', { room: b.roomNumber, bed: b.bedLabel }),
                markWord(b.mark ?? (b.onLeave ? 'on_leave' : null), n),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            {b.guardian ? (
              <View style={styles.head}>
                <Text variant="caption" tone="ink2" style={styles.grow}>
                  {`${b.guardian.name} · ${b.guardian.phone}`}
                </Text>
                {tel ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={n('hostel.callGuardian', { name: b.guardian.name })}
                    onPress={() => void Linking.openURL(tel).catch(() => undefined)}
                    style={styles.call}
                  >
                    <Text variant="label" tone="accent">
                      {n('hostel.call')}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </Card>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  grow: { flex: 1 },
  lookup: { gap: 12 },
  call: {
    minHeight: sizes.control,
    minWidth: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 8,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
  },
})
