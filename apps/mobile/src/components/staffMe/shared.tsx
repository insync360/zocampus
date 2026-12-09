import { View } from 'react-native'
import type { StatusKey } from '@shared/types/status'
import { useT } from '../../i18n'
import { writeFailure, type WriteFailure } from '../../data/staff/me-hr'
import { Card, Text } from '../../ui'
import { Pill } from '../Pill'

/** A write's failure in the reader's language: no network, a refusal the server names, or something else. */
export function useFailureText() {
  const me = useT('me')
  return (failure: WriteFailure): string => {
    if (failure.kind === 'offline') return me('native.staff.me.needsNetwork')
    if (failure.kind === 'refused') return me(`refusal.${failure.reason}`)
    if (failure.kind === 'upload') return me('claims.err.upload')
    return me('native.staff.me.failed')
  }
}

export const failureOf = writeFailure

/** The leave type's name: the app's four codes in the reader's language, a school's own type as it named it. */
export function useTypeName() {
  const me = useT('me')
  return (code: string, fallback: string): string =>
    ['CL', 'SL', 'EL', 'LOP'].includes(code) ? me(`leaveType.${code}`) : fallback
}

export function StatusPill({ tone, label }: { tone: StatusKey; label: string }) {
  return <Pill tone={tone}>{label}</Pill>
}

export function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
      <Text variant="body" tone="ink2" style={{ flex: 1 }}>
        {label}
      </Text>
      <Text variant="body" weight="semibold">
        {value}
      </Text>
    </View>
  )
}

export { Card }
