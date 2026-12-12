// One circular: who sent it and when, the body (or its Hindi / Kannada / Telugu translation), the file, and who it went
// to.
import * as WebBrowser from 'expo-web-browser'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type { ApiInboxCircular, CircularChannel } from '@shared/circulars'
import { formatDate, formatDateTime, parseISODate } from '@shared/format'
import type { Child } from '../../data/children'
import {
  circularFileLink,
  istLocal,
  translateLangs,
  useCircularTranslation,
  type TranslateLang,
} from '../../data/inbox'
import { LANGUAGE_NAMES, useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors } from '../../theme'
import { Card, Text, useToast } from '../../ui'
import { BackRow, LinkButton, useWriteError } from './bits'
import { FileCard } from './CircularsTab'

export const SCRIPT = { hi: 'devanagari', kn: 'kannada', te: 'telugu' } as const

/**
 * What a circular's view needs, shared by the staff notice (below) and the parent's circular
 * (src/components/parent/inboxCircular.tsx): the translation shown, the languages it has, and opening the file.
 */
export function useCircularView(circular: ApiInboxCircular, child?: Child) {
  const t = useT('parentInbox')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const errorText = useWriteError()
  // Which translation is showing; null = the body as the school wrote it.
  const [translated, setTranslated] = useState<TranslateLang | null>(null)
  const [opening, setOpening] = useState(false)
  const translation = useCircularTranslation(circular, child, translated)
  const available = translateLangs(circular)
  const sent = istLocal(circular.sentAt)

  const channelLabel = (ch: CircularChannel) =>
    ch === 'push' ? t('circulars.channel.app') : ch === 'whatsapp' ? 'WhatsApp' : 'SMS'

  async function openFile() {
    if (opening) return
    setOpening(true)
    try {
      const { url } = await circularFileLink(circular.id)
      // Only a secure link is opened: anything else from the server is treated as a failure, not followed.
      if (!/^https:\/\//i.test(url)) throw new Error('insecure_link')
      await WebBrowser.openBrowserAsync(url)
    } catch (error) {
      toast.show(errorText(error), 'error')
    } finally {
      setOpening(false)
    }
  }

  /** Whether to offer Translate: in English, any language it has; otherwise the app's own language. */
  const canTranslate = lang === 'en' ? available.length > 0 : available.includes(lang)
  return { lang, translated, setTranslated, translation, available, canTranslate, sent, channelLabel, openFile }
}

/**
 * `child`: the parent's child it is read for (a translation is filled for that family); none for a staff notice.
 * `onBack`: shows the Back row (the parent's inbox); a staff notice opens in a sheet with its own Close.
 */
export function CircularDetail({
  circular,
  child,
  today,
  onBack,
}: {
  circular: ApiInboxCircular
  child?: Child
  today: string
  onBack?: () => void
}) {
  const t = useT('parentInbox')
  const { lang, translated, setTranslated, translation, available, canTranslate, sent, channelLabel, openFile } =
    useCircularView(circular, child)

  return (
    <View style={styles.wrap}>
      {onBack ? <BackRow onBack={onBack} /> : null}
      <Card style={styles.card}>
        <Text variant="title" accessibilityRole="header">
          {circular.title}
        </Text>
        <Text variant="caption" tone="ink3">
          {t('circulars.from', { name: circular.sentBy, when: formatDateTime(sent, today, lang) })}
        </Text>
        <Text variant="body" tone="ink2" script={translation && translated ? SCRIPT[translated] : undefined}>
          {translation ?? circular.body}
        </Text>
        {translation ? (
          <Text variant="caption" tone="ink3">
            {t('circulars.translate.note')}
          </Text>
        ) : null}
        {canTranslate ? (
          lang !== 'en' ? (
            <LinkButton
              label={
                translated
                  ? t('circulars.translate.original')
                  : t('circulars.translate.to', { language: LANGUAGE_NAMES[lang] })
              }
              onPress={() => setTranslated(translated ? null : lang)}
            />
          ) : (
            <View style={styles.translate}>
              <Text variant="label" tone="ink3">
                {t('circulars.translate.label')}
              </Text>
              {available.map((l) => (
                <LinkButton
                  key={l}
                  lang={l}
                  label={LANGUAGE_NAMES[l]}
                  selected={translated === l}
                  onPress={() => setTranslated(l)}
                />
              ))}
              {translated ? (
                <LinkButton label={t('circulars.translate.original')} onPress={() => setTranslated(null)} />
              ) : null}
            </View>
          )
        ) : null}
        {circular.attachment ? (
          circular.attachment.hasFile ? (
            <FileCard
              name={circular.attachment.fileName}
              note={t('native.inbox.openFile')}
              onPress={() => void openFile()}
            />
          ) : (
            <FileCard name={circular.attachment.fileName} note={t('native.inbox.noFile')} />
          )
        ) : null}
        <View style={styles.footer}>
          <Text variant="caption" tone="ink3">
            {t('circulars.sentTo', {
              audience: circular.audienceLabel,
              date: formatDate(parseISODate(sent.slice(0, 10)), { lang }),
              channels: circular.channels.map(channelLabel).join(', '),
            })}
          </Text>
        </View>
      </Card>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  card: { gap: 12 },
  translate: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, paddingTop: 12 },
})
