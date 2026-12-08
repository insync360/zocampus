// Homework posted for one class-subject, newest first, with "Seen by N of M parents" and Post homework.
import { Linking, Pressable, StyleSheet, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import type { ApiHomework } from '@shared/learning'
import { learningApi } from '../../data/client'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { sizes } from '../../theme'
import { Button, Card, EmptyState, Text, useToast } from '../../ui'

interface ClassHomeworkProps {
  homework: ApiHomework[]
  /** "10-A Maths" */
  label: string
  sectionLabel: string
  onPost: () => void
}

export function ClassHomework({ homework, label, sectionLabel, onPost }: ClassHomeworkProps) {
  const t = useT('teacher')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()

  async function openFile(h: ApiHomework) {
    try {
      const link = await learningApi.attachmentLink(h.id)
      await Linking.openURL(link.url)
    } catch {
      toast.show(t('hw.openFailed'), 'error')
    }
  }

  return (
    <View style={styles.list}>
      <Button label={t('postHomework')} onPress={onPost} />
      {homework.length === 0 ? (
        <EmptyState title={t('hw.emptyTitle', { label })} description={t('hw.emptyDesc', { section: sectionLabel })} />
      ) : (
        homework.map((h) => (
          <Card key={h.id} style={styles.card}>
            <Text variant="body" weight="semibold">
              {h.title}
            </Text>
            {h.description ? (
              <Text variant="caption" tone="ink2" numberOfLines={3}>
                {h.description}
              </Text>
            ) : null}
            <Text variant="caption" tone="ink3">
              {t('native.staff.class.dueOn', { date: formatDate(parseISODate(h.dueDate), { lang }) })}
            </Text>
            {h.attachment ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('hw.preview', { name: h.attachment.fileName })}
                disabled={!h.attachment.hasFile}
                onPress={() => void openFile(h)}
                style={styles.link}
              >
                <Text variant="caption" tone="accent">
                  {h.attachment.fileName}
                </Text>
              </Pressable>
            ) : null}
            {h.seen !== undefined && h.total !== undefined ? (
              <Text variant="caption" weight="semibold">
                {t('hw.seenBy', { seen: h.seen, total: h.total })}
              </Text>
            ) : null}
          </Card>
        ))
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  list: { gap: 10 },
  card: { gap: 4 },
  link: { minHeight: sizes.control, justifyContent: 'center', alignSelf: 'flex-start' },
})
