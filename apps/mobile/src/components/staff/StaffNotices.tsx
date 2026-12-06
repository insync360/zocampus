// Notices for staff on Today (the web's NonTeachingToday "Notices for staff"): the latest three circulars sent to this
// person (GET /v1/circulars/inbox). A staff circular's notification opens Today with `?circular=<id>` (src/links.ts):
// that circular opens in a sheet, is marked read, and the param is cleared on close. An id that isn't in the person's
// inbox opens nothing.
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import { istLocal, useCirculars, useMarkCircularRead } from '../../data/inbox'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { Card, ListRow, Sheet, Text } from '../../ui'
import { CircularDetail } from '../inbox/CircularDetail'
import { Pill } from '../Pill'

export function StaffNotices({ today }: { today: string | undefined }) {
  const t = useT('me')
  const tt = useT('teacher')
  const lang = usePrefs((s) => s.language)
  const router = useRouter()
  const params = useLocalSearchParams<{ circular?: string }>()
  const inbox = useCirculars()
  const markRead = useMarkCircularRead()
  const [openId, setOpenId] = useState<string | null>(null)
  const entries = [...(inbox.data?.entries ?? [])].sort((a, b) => b.sentAt.localeCompare(a.sentAt))
  const open = openId ? entries.find((c) => c.id === openId) : undefined

  // A tapped notification: open its circular once the inbox has it; an unknown id just clears the param.
  useEffect(() => {
    const id = params.circular
    if (!id || !inbox.isSuccess) return
    if (inbox.data.entries.some((c) => c.id === id)) setOpenId(id)
    router.setParams({ circular: undefined })
  }, [params.circular, inbox.isSuccess, inbox.data, router])

  useEffect(() => {
    if (open?.unread) void markRead(open.id).catch(() => undefined)
  }, [open?.id, open?.unread, markRead])

  return (
    <>
      {entries.length ? (
        <Card style={styles.card}>
          <Text variant="heading" accessibilityRole="header">
            {t('home.notices.title')}
          </Text>
          <View>
            {entries.slice(0, 3).map((c) => (
              <ListRow
                key={c.id}
                title={c.title}
                subtitle={formatDate(parseISODate(istLocal(c.sentAt).slice(0, 10)), { lang })}
                trailing={c.unread ? <Pill tone="warn">{tt('native.staff.today.unread')}</Pill> : undefined}
                onPress={() => setOpenId(c.id)}
              />
            ))}
          </View>
        </Card>
      ) : null}
      <Sheet visible={Boolean(open)} onClose={() => setOpenId(null)} title={t('home.notices.title')}>
        {open && today ? <CircularDetail circular={open} today={today} /> : null}
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({ card: { gap: 8 } })
