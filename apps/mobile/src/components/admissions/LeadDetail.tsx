// One family in the Admissions tab: details, Call and WhatsApp, Record visit, the field's stage moves (Contacted, or
// Lost with a reason; everything else happens on the website), notes, and the visits (the server's, plus any still on
// this phone). A family someone else owns is read-only: the person sees only their own visits on it.
import { router, type Href } from 'expo-router'
import { useState } from 'react'
import { Linking, StyleSheet, View } from 'react-native'
import {
  fieldMayMove,
  LEAD_LOST_REASON_MAX,
  LEAD_NOTE_MAX,
  type ApiLead,
  type ApiVisit,
} from '@shared/admissions-field'
import { formatDate, formatTime, parseISODate } from '@shared/format'
import type { Lang } from '@shared/locales'
import { istParts } from '@shared/threads'
import { useToday } from '../../data/inbox'
import {
  isReadOnlyLead,
  useAddNote,
  useLead,
  useLeadVisits,
  useMoveLead,
  useWaitingVisits,
  type ApiLeadReadOnly,
} from '../../data/staff/admissions'
import { useStaffMe } from '../../data/staff/me'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { Button, Card, Screen, Sheet, Text, TextField, useToast } from '../../ui'
import { BackRow, useWriteError } from '../inbox/bits'
import { Loadable } from '../Loadable'
import { StagePill, useFollowUpText, WaitingVisits } from './bits'

export function LeadDetail({ leadId }: { leadId: string }) {
  const lead = useLead(leadId || null)
  const back = () => (router.canGoBack() ? router.back() : router.replace('/(staff)/admissions' as Href))
  return (
    <Screen>
      <BackRow onBack={back} />
      <Loadable status={lead.status} error={lead.error} retry={() => void lead.refetch()}>
        {lead.data ? (
          isReadOnlyLead(lead.data) ? (
            <ReadOnlyBody lead={lead.data} />
          ) : (
            <LeadBody lead={lead.data} />
          )
        ) : null}
      </Loadable>
    </Screen>
  )
}

const recordVisit = (leadId: string) =>
  router.push({ pathname: '/(staff)/admissions/visit', params: { leadId } } as unknown as Href)

/** Someone else's family: the child, the class and its owner, Record visit, and my own visits on it. Nothing else. */
function ReadOnlyBody({ lead }: { lead: ApiLeadReadOnly }) {
  const n = useT('native')
  const waiting = useWaitingVisits().filter((v) => v.item.target === lead.id)
  return (
    <View style={styles.body}>
      <View style={styles.head}>
        <Text variant="title" accessibilityRole="header">
          {lead.childName}
        </Text>
        <Text variant="body" tone="ink2">
          {lead.classApplying}
        </Text>
      </View>
      <Text variant="body" tone="ink2">
        {n('admissions.otherOwner', { name: lead.ownerName ?? '—' })}
      </Text>
      <Button label={n('admissions.recordVisit')} onPress={() => recordVisit(lead.id)} />
      <WaitingVisits visits={waiting} />
      <Visits leadId={lead.id} given={lead.visits} />
    </View>
  )
}

function LeadBody({ lead }: { lead: ApiLead }) {
  const n = useT('native')
  const today = useToday()
  const me = useStaffMe()
  const followUp = useFollowUpText()(lead, today)
  const mine = !!me.data?.staffId && lead.ownerId === me.data.staffId
  const waiting = useWaitingVisits().filter((v) => v.item.target === lead.id)
  const digits = lead.phone.replace(/[^0-9]/g, '')
  return (
    <View style={styles.body}>
      <View style={styles.head}>
        <Text variant="title" accessibilityRole="header">
          {lead.childName}
        </Text>
        <StagePill stage={lead.stage} />
        <Text variant="body" tone="ink2">
          {`${lead.classApplying} · ${lead.parentName} · ${lead.phone}`}
        </Text>
        {lead.area ? (
          <Text variant="caption" tone="ink3">
            {lead.area}
          </Text>
        ) : null}
        {followUp ? (
          <Text variant="caption" tone={lead.nextFollowUp && lead.nextFollowUp < today ? 'bad' : 'ink2'}>
            {followUp}
          </Text>
        ) : null}
      </View>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Button
            tone="secondary"
            label={n('admissions.call')}
            onPress={() => void Linking.openURL(`tel:${lead.phone}`).catch(() => undefined)}
          />
        </View>
        <View style={styles.flex}>
          <Button
            tone="secondary"
            label={n('admissions.whatsapp')}
            onPress={() => void Linking.openURL(`https://wa.me/${digits}`).catch(() => undefined)}
          />
        </View>
      </View>
      <Button label={n('admissions.recordVisit')} onPress={() => recordVisit(lead.id)} />
      {mine ? (
        <StageMoves lead={lead} />
      ) : (
        <Text variant="body" tone="ink2">
          {n('admissions.otherOwner', { name: lead.ownerName ?? '—' })}
        </Text>
      )}
      <WaitingVisits visits={waiting} />
      <Visits leadId={lead.id} />
      {mine ? <Notes lead={lead} /> : null}
    </View>
  )
}

function StageMoves({ lead }: { lead: ApiLead }) {
  const n = useT('native')
  const toast = useToast()
  const writeError = useWriteError()
  const move = useMoveLead(lead.id)
  const [lostOpen, setLostOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const canContact = fieldMayMove(lead.stage, 'contacted')
  const canLose = fieldMayMove(lead.stage, 'lost')
  if (!canContact && !canLose) return null

  async function run(change: Parameters<typeof move.mutateAsync>[0]) {
    try {
      await move.mutateAsync(change)
      setLostOpen(false)
      setReason('')
      toast.show(n('admissions.stageMoved'))
    } catch (e) {
      setError(writeError(e))
    }
  }

  return (
    <View style={styles.actions}>
      {canContact ? (
        <Button
          tone="secondary"
          label={n('admissions.markContacted')}
          loading={move.isPending && !lostOpen}
          onPress={() => void run({ stage: 'contacted' })}
        />
      ) : null}
      {canLose ? <Button tone="secondary" label={n('admissions.markLost')} onPress={() => setLostOpen(true)} /> : null}
      {error && !lostOpen ? (
        <Text variant="caption" tone="bad" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <Sheet visible={lostOpen} onClose={() => setLostOpen(false)} title={n('admissions.markLost')}>
        <View style={styles.actions}>
          <TextField
            label={n('admissions.lostReason')}
            value={reason}
            onChangeText={setReason}
            maxLength={LEAD_LOST_REASON_MAX}
            error={error}
          />
          <Button
            tone="destructive"
            label={n('admissions.markLost')}
            loading={move.isPending}
            onPress={() => {
              if (!reason.trim()) return setError(n('admissions.required'))
              void run({ stage: 'lost', lostReason: reason.trim() })
            }}
          />
        </View>
      </Sheet>
    </View>
  )
}

/** The family's visits: the read-only view brings my own with it; otherwise GET /leads/:id/visits. */
function Visits({ leadId, given }: { leadId: string; given?: ApiVisit[] }) {
  const n = useT('native')
  const lang = usePrefs((s) => s.language)
  const fetched = useLeadVisits(given ? null : leadId)
  const visits = given ? { status: 'success' as const, error: null, data: given, refetch: () => undefined } : fetched
  return (
    <View style={styles.actions}>
      <Text variant="heading" accessibilityRole="header">
        {n('admissions.visitsTitle')}
      </Text>
      <Loadable status={visits.status} error={visits.error} retry={() => void visits.refetch()}>
        {visits.data?.length ? (
          [...visits.data]
            .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
            .map((v) => {
              const at = new Date(v.capturedAt)
              return (
                <Card key={v.id}>
                  <Text variant="body" weight="semibold">
                    {n(`admissions.outcome.${v.outcome}`)}
                  </Text>
                  <Text variant="caption" tone="ink2">
                    {n('admissions.visitBy', { time: dayAndTime(at, lang), name: v.visitedByName })}
                  </Text>
                  <Text variant="caption" tone="ink3">
                    {v.hasPhoto ? n('admissions.withPhoto') : n('admissions.withoutPhoto')}
                  </Text>
                  {v.note ? <Text variant="body">{v.note}</Text> : null}
                </Card>
              )
            })
        ) : (
          <Text variant="body" tone="ink3">
            {n('admissions.noVisits')}
          </Text>
        )}
      </Loadable>
    </View>
  )
}

/** "Mon, 7 Dec, 10:00 AM": the IST day and IST time (whatever the phone's zone), so an older entry never reads as today. */
export function dayAndTime(at: Date, lang: Lang): string {
  const ist = istParts(at)
  return `${formatDate(parseISODate(ist.date), { lang })}, ${formatTime(ist.time)}`
}

function Notes({ lead }: { lead: ApiLead }) {
  const n = useT('native')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const writeError = useWriteError()
  const add = useAddNote(lead.id)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  return (
    <View style={styles.actions}>
      <Text variant="heading" accessibilityRole="header">
        {n('admissions.notesTitle')}
      </Text>
      {lead.notes.length ? (
        lead.notes.map((note, i) => (
          <Card key={`${note.at}-${i}`}>
            <Text variant="body">{note.text}</Text>
            <Text variant="caption" tone="ink3">
              {`${note.by} · ${dayAndTime(new Date(note.at), lang)}`}
            </Text>
          </Card>
        ))
      ) : (
        <Text variant="body" tone="ink3">
          {n('admissions.noNotes')}
        </Text>
      )}
      <TextField
        label={n('admissions.noteLabel')}
        value={text}
        onChangeText={setText}
        maxLength={LEAD_NOTE_MAX}
        error={error}
      />
      <Button
        tone="secondary"
        label={n('admissions.addNote')}
        loading={add.isPending}
        onPress={() => {
          if (!text.trim()) return setError(n('admissions.required'))
          setError(null)
          add.mutate(text.trim(), {
            onSuccess: () => {
              setText('')
              toast.show(n('admissions.noteAdded'))
            },
            onError: (e) => setError(writeError(e)),
          })
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  head: { gap: 6 },
  row: { flexDirection: 'row', gap: 8 },
  flex: { flex: 1 },
  actions: { gap: 8 },
})
