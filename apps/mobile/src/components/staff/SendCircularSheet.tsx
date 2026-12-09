// Send circular from the principal's Today (the web's SendCircularPanel): who it goes to, how (the app, plus WhatsApp
// or SMS where the school has them on), the title and message, then "Check and send" shows the server's estimate (who
// it reaches, what the paid messages cost) before "Send now". Send now only: scheduling stays on the website.
// "Write with AI" shows when the school has a writer (GET /v1/circulars/channels), and only fills the form.
//
// One Idempotency-Key per compose: a double tap or a retry after no answer sends one circular; only after the server
// definitely refused a send does changing anything start a new key (composeKey).
import { useEffect, useRef, useState } from 'react'
import { ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { formatINRPaise, formatNumber } from '@shared/format'
import { MIN_DRAFT_PROMPT, MAX_DRAFT_PROMPT, type DraftLanguage } from '@shared/circular-draft'
import { MAX_CIRCULAR_BODY, MAX_CIRCULAR_TITLE, audienceLabel, type CircularReach } from '@shared/circulars'
import {
  audienceSpec,
  channelChoices,
  channelsOf,
  composeKey,
  useCircularChannels,
  useCircularEstimate,
  useCircularSections,
  useDraftCircular,
  useSendCircular,
  type AudienceChoice,
  type ChannelChoice,
} from '../../data/staff/principal'
import { useT, type TFunction } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, fontFamily, radii } from '../../theme'
import { Button, Sheet, Text, TextField, useToast } from '../../ui'
import { useWriteError } from '../inbox/bits'
import { ChipRow } from './ChipRow'

const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

/** "1,250 parents" / "72 staff" / "3 numbers". */
export function reachText(reach: Pick<CircularReach, 'unit' | 'recipients'>, t: TFunction): string {
  const count = formatNumber(reach.recipients)
  return reach.unit === 'staff'
    ? t('circular.reach.staff', { count })
    : reach.unit === 'numbers'
      ? t('circular.reach.numbers', { count: reach.recipients })
      : t('circular.reach.parents', { count: reach.recipients })
}

export function SendCircularSheet({ onClose }: { onClose: () => void }) {
  const t = useT('principal')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const writeError = useWriteError()
  const channelsQuery = useCircularChannels(true)
  const sectionsQuery = useCircularSections(true)
  const sections = [...(sectionsQuery.data ?? [])].sort((a, b) => natural(a.label, b.label))
  const choices = channelChoices(channelsQuery.data)
  const [audience, setAudience] = useState<AudienceChoice>('all_parents')
  const [channelPick, setChannelPick] = useState<ChannelChoice | null>(null)
  // The channel is set once, when the school's channels are in (WhatsApp, as the web panel, when the school has it;
  // else the app), and then only the person changes it: it never switches by itself to a paid channel.
  useEffect(() => {
    if (channelPick === null && channelsQuery.data)
      setChannelPick(channelChoices(channelsQuery.data).includes('whatsapp') ? 'whatsapp' : 'app')
  }, [channelPick, channelsQuery.data])
  const channel: ChannelChoice = channelPick ?? 'app'
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [tried, setTried] = useState(false)
  const [step, setStep] = useState<'compose' | 'confirm'>('compose')
  const key = useRef(composeKey()).current
  const sending = useRef(false)
  const send = useSendCircular()
  const spec = audienceSpec(audience, sections)
  const channels = channelsOf(channel)
  const estimate = useCircularEstimate({ audience: spec, channels, title: title.trim() }, step === 'confirm')

  const edited = () => key.edited()
  const titleError = tried && !title.trim() ? t('circular.titleError') : null
  const bodyError = tried && !body.trim() ? t('circular.bodyError') : null

  const audienceChips = [
    { key: 'all_parents' as AudienceChoice, label: t('circular.audience.allParents') },
    { key: 'all_staff' as AudienceChoice, label: t('circular.audience.allStaff') },
    ...sections.map((s) => ({
      key: `section:${s.id}` as AudienceChoice,
      label: t('circular.audience.class', { section: s.label }),
    })),
  ]
  const shownAudience = audienceChips.find((a) => a.key === audience)?.label ?? (spec ? audienceLabel(spec) : '')

  function review() {
    if (channelPick === null) return
    setTried(true)
    if (!title.trim() || !body.trim() || !spec) return
    setStep('confirm')
  }

  async function sendNow() {
    // A second tap while the first is on its way does nothing (and would carry the same key anyway).
    if (sending.current || !spec) return
    sending.current = true
    try {
      const sent = await send.mutateAsync({
        body: { title: title.trim(), body: body.trim(), audience: spec, channels },
        key: key.current(),
      })
      onClose()
      const reach = estimate.data
        ? { unit: estimate.data.unit, recipients: sent.stats?.recipients ?? estimate.data.recipients }
        : null
      toast.show(
        `${t('circular.sent')}\n${t('native.staff.principal.today.sentDesc', { audience: shownAudience, reach: reach ? reachText(reach, t) : '' })}`,
        'success',
      )
    } catch (error) {
      key.failed(error)
      toast.show(`${t('native.staff.principal.today.notSent')}\n${writeError(error)}`, 'error')
    } finally {
      sending.current = false
    }
  }

  return (
    <Sheet visible onClose={onClose} title={t('circular.title')}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.gap}>
        {step === 'compose' ? (
          <>
            <Text variant="caption" tone="ink3">
              {t('native.staff.principal.today.circularDesc')}
            </Text>
            {channelsQuery.data?.writer ? (
              <WriteWithAi
                writer={channelsQuery.data.writer}
                languages={channelsQuery.data.writerLanguages}
                lang={lang}
                audience={shownAudience}
                current={{ title, body }}
                onDraft={(d) => {
                  edited()
                  setTitle(d.title.slice(0, MAX_CIRCULAR_TITLE))
                  setBody(d.body.slice(0, MAX_CIRCULAR_BODY))
                }}
              />
            ) : null}
            <Text variant="label">{t('circular.to')}</Text>
            <ChipRow
              label={t('circular.to')}
              chips={audienceChips}
              active={audience}
              onChange={(k) => {
                edited()
                setAudience(k)
              }}
            />
            <Text variant="label">{t('native.staff.principal.today.channel')}</Text>
            {channelPick !== null ? (
              <ChipRow
                label={t('native.staff.principal.today.channel')}
                // The chosen channel stays offered even if a later read of the school's channels leaves it out.
                chips={[...new Set<ChannelChoice>([...choices, channelPick])].map((k) => ({
                  key: k,
                  label: t(`native.staff.principal.today.channel.${k}`),
                }))}
                active={channel}
                onChange={(k) => {
                  edited()
                  setChannelPick(k)
                }}
              />
            ) : channelsQuery.isError ? (
              <>
                <Text variant="body">{writeError(channelsQuery.error)}</Text>
                <Button tone="secondary" label={c('retry')} onPress={() => void channelsQuery.refetch()} />
              </>
            ) : null}
            <TextField
              label={t('circular.titleLabel')}
              value={title}
              onChangeText={(v) => {
                edited()
                setTitle(v)
              }}
              maxLength={MAX_CIRCULAR_TITLE}
              error={titleError}
            />
            <View style={styles.field}>
              <Text variant="label">{t('circular.message')}</Text>
              <TextInput
                accessibilityLabel={t('circular.message')}
                value={body}
                onChangeText={(v) => {
                  edited()
                  setBody(v)
                }}
                placeholder={t('circular.bodyPlaceholder')}
                placeholderTextColor={colors.ink3}
                multiline
                maxLength={MAX_CIRCULAR_BODY}
                style={[styles.multiline, { fontFamily: fontFamily.latin.regular }, bodyError ? styles.invalid : null]}
              />
              {bodyError ? (
                <Text variant="caption" style={styles.error} accessibilityLiveRegion="polite">
                  {bodyError}
                </Text>
              ) : null}
            </View>
            <Button label={t('native.staff.principal.today.review')} disabled={channelPick === null} onPress={review} />
          </>
        ) : (
          <>
            <Text variant="body" weight="semibold">
              {title.trim()}
            </Text>
            <Text variant="caption" tone="ink2">
              {`${shownAudience} · ${t(`native.staff.principal.today.channel.${channel}`)}`}
            </Text>
            <Text variant="label">{t('native.staff.principal.estimate')}</Text>
            <EstimateLines estimate={estimate.data} error={estimate.isError ? writeError(estimate.error) : null} />
            {estimate.isError ? (
              <Button tone="secondary" label={c('retry')} onPress={() => void estimate.refetch()} />
            ) : null}
            <Button
              label={t('native.staff.principal.today.sendNow')}
              loading={send.isPending}
              disabled={!estimate.data || estimate.data.recipients === 0}
              onPress={() => void sendNow()}
            />
            <Button
              tone="secondary"
              label={t('native.staff.principal.today.edit')}
              disabled={send.isPending}
              onPress={() => setStep('compose')}
            />
          </>
        )}
      </ScrollView>
    </Sheet>
  )
}

function EstimateLines({ estimate: e, error }: { estimate: CircularReach | undefined; error: string | null }) {
  const t = useT('principal')
  if (error) return <Text variant="body">{error}</Text>
  if (!e) return <Text variant="body">{t('native.staff.principal.today.estimating')}</Text>
  if (e.recipients === 0) return <Text variant="body">{t('native.staff.principal.today.nobody')}</Text>
  const paid = e.whatsapp + e.sms
  return (
    <View style={styles.lines}>
      <Text variant="body">
        {t('native.staff.principal.today.reach', { reach: reachText(e, t), inApp: formatNumber(e.inApp) })}
      </Text>
      {paid > 0 ? (
        <Text variant="body">
          {t('native.staff.principal.today.paid', { whatsapp: formatNumber(e.whatsapp), sms: formatNumber(e.sms) })}
        </Text>
      ) : null}
      <Text variant="body">
        {e.estimatedPaise > 0
          ? t('native.staff.principal.today.cost', { cost: formatINRPaise(e.estimatedPaise / 100) })
          : t('circular.costFree')}
      </Text>
      {e.notReached > 0 ? (
        <Text variant="caption" tone="ink3">
          {t('native.staff.principal.today.notReached', { count: e.notReached })}
        </Text>
      ) : null}
    </View>
  )
}

/** The writer: say what it is about, and the title and message are written into the form. Never sends. */
function WriteWithAi({
  writer,
  languages,
  lang,
  audience,
  current,
  onDraft,
}: {
  writer: 'ai' | 'sample'
  languages: DraftLanguage[]
  lang: DraftLanguage
  audience: string
  current: { title: string; body: string }
  onDraft: (draft: { title: string; body: string }) => void
}) {
  const t = useT('principal')
  const writeError = useWriteError()
  const draft = useDraftCircular()
  const [prompt, setPrompt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [written, setWritten] = useState(false)

  async function write() {
    const ask = prompt.trim()
    if (ask.length < MIN_DRAFT_PROMPT) {
      setError(t('native.staff.principal.today.ai.tooShort'))
      return
    }
    if (draft.isPending) return
    setError(null)
    try {
      const result = await draft.mutateAsync({
        prompt: ask,
        language: languages.includes(lang) ? lang : 'en',
        audience: audience || undefined,
        ...(current.title.trim() && current.body.trim()
          ? {
              current: {
                title: current.title.slice(0, MAX_CIRCULAR_TITLE),
                body: current.body.slice(0, MAX_CIRCULAR_BODY),
              },
            }
          : {}),
      })
      onDraft({ title: result.title, body: result.body })
      setWritten(true)
    } catch (e) {
      setError(writeError(e))
    }
  }

  return (
    <View style={styles.ai}>
      <Text variant="label">{t('native.staff.principal.today.ai.title')}</Text>
      <Text variant="caption" tone="ink3">
        {writer === 'sample' ? t('native.staff.principal.today.ai.sample') : t('native.staff.principal.today.ai.note')}
      </Text>
      <TextField
        label={t('native.staff.principal.today.ai.prompt')}
        value={prompt}
        onChangeText={setPrompt}
        maxLength={MAX_DRAFT_PROMPT}
        error={error}
      />
      <Button
        tone="secondary"
        label={t('native.staff.principal.today.ai.write')}
        loading={draft.isPending}
        onPress={() => void write()}
      />
      {written && !error ? (
        <Text variant="caption" tone="ink2">
          {t('native.staff.principal.today.ai.written')}
        </Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  lines: { gap: 4 },
  field: { gap: 6 },
  ai: { gap: 8, padding: 12, borderRadius: radii.card, borderWidth: 1, borderColor: colors.brand },
  multiline: {
    minHeight: 120,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.control,
    padding: 12,
    fontSize: 16,
    color: colors.ink,
    textAlignVertical: 'top',
  },
  invalid: { borderColor: colors.bad },
  error: { color: colors.bad },
})
