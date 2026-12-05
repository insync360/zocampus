import DateTimePicker, { DateTimePickerAndroid, type DateTimePickerEvent } from '@react-native-community/datetimepicker'
import { useState } from 'react'
import { Platform, Pressable, StyleSheet, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import { useT } from '../i18n'
import { usePrefs } from '../store/prefs'
import { colors, radii, sizes } from '../theme'
import { Text } from '../ui'

/** An ISO date as a Date at local noon, so no timezone shifts it to another day. */
export function isoToPickerDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  return new Date(y, m - 1, d, 12)
}

/** The calendar day the picker shows, as an ISO date. */
export function pickerDateToIso(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
}

export interface DateFieldProps {
  label: string
  /** YYYY-MM-DD */
  value: string
  onChange: (iso: string) => void
  /** Inclusive limits, YYYY-MM-DD: a date outside them can't be chosen. */
  min: string
  max: string
  error?: string | null
}

/** A date chosen with the system date picker (a dialog on Android, an inline spinner on iOS), shown in the app's language. */
export function DateField({ label, value, onChange, min, max, error }: DateFieldProps) {
  const t = useT('parentCore')
  const lang = usePrefs((s) => s.language)
  const [open, setOpen] = useState(false)

  function pick(event: DateTimePickerEvent, date?: Date) {
    if (Platform.OS !== 'android') setOpen(false)
    if (event.type === 'dismissed' || !date) return
    const iso = pickerDateToIso(date)
    // The picker enforces the limits; this is the second guard.
    if (iso < min || iso > max) return
    onChange(iso)
  }

  function show() {
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value: isoToPickerDate(value >= min && value <= max ? value : min),
        mode: 'date',
        minimumDate: isoToPickerDate(min),
        maximumDate: isoToPickerDate(max),
        onChange: pick,
      })
    } else {
      setOpen((o) => !o)
    }
  }

  const shown = formatDate(parseISODate(value), { lang })
  return (
    <View style={styles.field}>
      <Text variant="label">{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${shown}. ${t('native.attendance.chooseDate')}`}
        onPress={show}
        style={[styles.box, error ? { borderColor: colors.bad } : null]}
      >
        <Text variant="body">{shown}</Text>
      </Pressable>
      {open && Platform.OS !== 'android' ? (
        <DateTimePicker
          testID={`picker-${label}`}
          value={isoToPickerDate(value)}
          mode="date"
          display="spinner"
          minimumDate={isoToPickerDate(min)}
          maximumDate={isoToPickerDate(max)}
          onChange={pick}
        />
      ) : null}
      {error ? (
        <Text variant="caption" tone="bad" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  box: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
})
