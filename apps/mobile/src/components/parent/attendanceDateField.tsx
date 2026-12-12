import DateTimePicker, { DateTimePickerAndroid, type DateTimePickerEvent } from '@react-native-community/datetimepicker'
import type { LucideIcon } from 'lucide-react-native'
import { useState } from 'react'
import { Platform, Pressable, StyleSheet, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import { useT } from '../../i18n'
import { pColors, pRadii, pShadow, pSizes, pSpace } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { PText } from '../../ui/parent'
import { isoToPickerDate, pickerDateToIso } from '../DateField'

export interface PDateFieldProps {
  label: string
  /** YYYY-MM-DD */
  value: string
  onChange: (iso: string) => void
  /** Inclusive limits, YYYY-MM-DD: a date outside them can't be chosen. */
  min: string
  max: string
  error?: string | null
  /** The export's calendar_today / event glyph, in primary. Decorative. */
  icon: LucideIcon
}

/**
 * apply_leave's date pill: a glass rounded-full field with a primary calendar glyph and the date in the app's language.
 * Same behaviour as the shared DateField (the system picker, a dialog on Android and an inline spinner on iOS, limited
 * to `min`…`max`, with a second guard on the answer). The staff screens keep the shared one.
 */
export function PDateField({ label, value, onChange, min, max, error, icon: Icon }: PDateFieldProps) {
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
      <PText variant="label" tone="variant">
        {label}
      </PText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${shown}. ${t('native.attendance.chooseDate')}`}
        onPress={show}
        style={({ pressed }) => [styles.pill, error ? styles.bad : null, pressed && styles.pressed]}
      >
        <Icon color={pColors.primary} size={pSizes.iconSm} strokeWidth={2} />
        <PText variant="body" style={styles.value} tabular>
          {shown}
        </PText>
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
        <PText variant="bodySm" tone="error" accessibilityRole="alert">
          {error}
        </PText>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  // Two side by side (the export's grid-cols-2); at a large font each takes the whole row.
  field: { flexGrow: 1, flexBasis: '45%', minWidth: 140, gap: pSpace.xs },
  pill: {
    minHeight: pSizes.control,
    flexDirection: 'row',
    alignItems: 'center',
    gap: pSpace.sm,
    paddingHorizontal: pSpace.lg,
    paddingVertical: pSpace.md,
    borderRadius: pRadii.full,
    backgroundColor: pColors.glass,
    borderWidth: 1,
    borderColor: 'transparent',
    ...pShadow.glass,
  },
  bad: { borderColor: pColors.error },
  pressed: { opacity: 0.85 },
  value: { flexShrink: 1 },
})
