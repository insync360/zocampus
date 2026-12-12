// One circular for the parent, in the inbox export's look: who sent it and when, the body (or its Hindi / Kannada /
// Telugu translation), the file, and who it went to. The behaviour is CircularDetail's (useCircularView); staff
// notices keep CircularDetail's own look.
import { Pressable, StyleSheet, View } from 'react-native'
import type { ApiInboxCircular } from '@shared/circulars'
import { formatDate, formatDateTime, parseISODate } from '@shared/format'
import type { Child } from '../../data/children'
import { LANGUAGE_NAMES, useT } from '../../i18n'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { Chip, GlassCard, iconFor, PButton, PText } from '../../ui/parent'
import { SCRIPT, useCircularView } from '../inbox/CircularDetail'
import { InboxBack } from './inboxBits'

export function InboxCircular({
  circular,
  child,
  today,
  onBack,
}: {
  circular: ApiInboxCircular
  child: Child
  today: string
  onBack: () => void
}) {
  const t = useT('parentInbox')
  const { lang, translated, setTranslated, translation, available, canTranslate, sent, channelLabel, openFile } =
    useCircularView(circular, child)

  return (
    <View style={styles.wrap}>
      <InboxBack onBack={onBack} />
      <GlassCard style={styles.card}>
        <PText variant="labelSm" tone="variant" tabular>
          {t('circulars.from', { name: circular.sentBy, when: formatDateTime(sent, today, lang) })}
        </PText>
        <PText variant="headline" accessibilityRole="header">
          {circular.title}
        </PText>
        <PText variant="bodyLg" script={translation && translated ? SCRIPT[translated] : undefined}>
          {translation ?? circular.body}
        </PText>
        {translation ? (
          <PText variant="bodySm" tone="variant">
            {t('circulars.translate.note')}
          </PText>
        ) : null}
        {canTranslate ? (
          lang !== 'en' ? (
            <PButton
              tone="ghost"
              label={
                translated
                  ? t('circulars.translate.original')
                  : t('circulars.translate.to', { language: LANGUAGE_NAMES[lang] })
              }
              onPress={() => setTranslated(translated ? null : lang)}
            />
          ) : (
            <View style={styles.translate}>
              <PText variant="label" tone="variant">
                {t('circulars.translate.label')}
              </PText>
              <View style={styles.chips}>
                {available.map((l) => (
                  <Chip
                    key={l}
                    label={LANGUAGE_NAMES[l]}
                    script={SCRIPT[l]}
                    selected={translated === l}
                    onPress={() => setTranslated(l)}
                  />
                ))}
                {translated ? (
                  <Chip
                    label={t('circulars.translate.original')}
                    selected={false}
                    onPress={() => setTranslated(null)}
                  />
                ) : null}
              </View>
            </View>
          )
        ) : null}
        {circular.attachment ? (
          <InboxFile
            name={circular.attachment.fileName}
            note={circular.attachment.hasFile ? t('native.inbox.openFile') : t('native.inbox.noFile')}
            onPress={circular.attachment.hasFile ? () => void openFile() : undefined}
          />
        ) : null}
        <View style={styles.footer}>
          <PText variant="bodySm" tone="variant">
            {t('circulars.sentTo', {
              audience: circular.audienceLabel,
              date: formatDate(parseISODate(sent.slice(0, 10)), { lang }),
              channels: circular.channels.map(channelLabel).join(', '),
            })}
          </PText>
        </View>
      </GlassCard>
    </View>
  )
}

/** The circular's file: a surface-container tile with the file icon; one button when the school attached it. */
function InboxFile({ name, note, onPress }: { name: string; note: string; onPress?: () => void }) {
  const File = iconFor('description')
  const content = (
    <View style={styles.file}>
      <View style={styles.fileIcon}>
        <File size={20} color={pColors.primary} strokeWidth={2} />
      </View>
      <View style={styles.flex}>
        <PText variant="labelLg">{name}</PText>
        <PText variant="bodySm" tone={onPress ? 'primary' : 'variant'}>
          {note}
        </PText>
      </View>
    </View>
  )
  if (!onPress) return content
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${note}: ${name}`}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      {content}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: pSpace.lg },
  card: { gap: pSpace.md },
  flex: { flex: 1, flexShrink: 1 },
  translate: { gap: pSpace.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  file: {
    minHeight: pSizes.control,
    flexDirection: 'row',
    alignItems: 'center',
    gap: pSpace.md,
    padding: pSpace.md,
    borderRadius: pRadii.lg,
    backgroundColor: pColors.surfaceContainerLow,
  },
  fileIcon: {
    width: 40,
    height: 40,
    borderRadius: pRadii.full,
    backgroundColor: pColors.surfaceContainerLowest,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.8 },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: pColors.outlineVariant,
    paddingTop: pSpace.md,
  },
})
