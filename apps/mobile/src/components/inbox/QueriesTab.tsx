// The family's queries about the selected child (the web's QueriesTab): raise one, follow its status, read the
// school's replies and answer them. A resolved query takes no more replies. Drawn in the parent redesign's look (the
// inbox export's glass cards); "Raise a query" is src/components/parent/inboxRaiseQuery.tsx.
import { StyleSheet, View } from 'react-native'
import { formatDateTime } from '@shared/format'
import type { ApiParentQuery } from '@shared/threads'
import { istLocal } from '../../data/inbox'
import { useReplyToQuery } from '../../data/inboxThreads'
import { useT } from '../../i18n'
import { pSpace } from '../../parentTheme'
import { useToast } from '../../ui'
import { GlassCard, iconFor, PButton, PText } from '../../ui/parent'
import { InboxBack, InboxEmpty } from '../parent/inboxBits'
import { InboxChatThread, InboxComposer } from '../parent/inboxChat'
import { InboxChatScreen } from '../parent/inboxChatScreen'
import { CATEGORY_KEY, QueryStatusPill } from '../parent/inboxQueryMeta'
import { useWriteError } from './bits'

export { CATEGORY_KEY }

export function QueryList({
  queries,
  today,
  onOpen,
  onRaise,
}: {
  queries: ApiParentQuery[]
  today: string
  onOpen: (id: string) => void
  onRaise: () => void
}) {
  const t = useT('parentInbox')
  return (
    <View style={styles.wrap}>
      <PText variant="bodySm" tone="variant">
        {t('queries.intro')}
      </PText>
      <PButton label={t('queries.raise')} icon={iconFor('add')} onPress={onRaise} />
      {queries.length === 0 ? (
        <InboxEmpty title={t('queries.empty.title')} description={t('queries.empty.description')} />
      ) : (
        <View accessibilityLabel={t('queries.tableLabel')} style={styles.list}>
          {queries.map((q) => (
            <GlassCard
              key={q.id}
              accessibilityLabel={`${q.ref}, ${t(CATEGORY_KEY[q.category])}`}
              testID={`query-${q.id}`}
              onPress={() => onOpen(q.id)}
              style={styles.card}
            >
              <View style={styles.titleRow}>
                <QueryStatusPill status={q.status} />
                <PText variant="labelSm" tone="variant" tabular style={styles.when}>
                  {`${t('queries.col.updated')}: ${formatDateTime(istLocal(q.updatedAt), today)}`}
                </PText>
              </View>
              <PText variant="title">{`${q.ref} · ${t(CATEGORY_KEY[q.category])}`}</PText>
              <PText variant="bodySm" tone="variant" numberOfLines={2}>
                {q.messages[0]?.text ?? ''}
              </PText>
            </GlassCard>
          ))}
        </View>
      )}
    </View>
  )
}

export function QueryView({ query, today, onBack }: { query: ApiParentQuery; today: string; onBack: () => void }) {
  const t = useT('parentInbox')
  const toast = useToast()
  const errorText = useWriteError()
  const reply = useReplyToQuery()
  return (
    <InboxChatScreen
      head={(compact) => (
        <>
          <InboxBack onBack={onBack} />
          <View style={styles.head}>
            {/* With the keyboard up the bar keeps Back and the query's name only, to leave room for the box. */}
            {compact ? null : <QueryStatusPill status={query.status} />}
            <PText variant="title" accessibilityRole="header">
              {`${query.ref} · ${t(CATEGORY_KEY[query.category])}`}
            </PText>
            {compact ? null : (
              <PText variant="bodySm" tone="variant">
                {t('queries.raisedMeta', {
                  child: query.student.firstName,
                  when: formatDateTime(istLocal(query.raisedAt), today),
                })}
              </PText>
            )}
          </View>
        </>
      )}
      composer={
        <InboxComposer
          sendLabel={t('queries.sendReply')}
          placeholder={t('queries.replyPlaceholder')}
          disabled={query.status === 'resolved'}
          disabledReason={t('queries.resolvedNote')}
          onSend={async (text, draft) => {
            try {
              await reply(query.id, text, draft)
              toast.show(`${t('queries.replySent')}\n${query.ref}`)
              return true
            } catch (error) {
              toast.show(`${t('queries.replyFailed')}\n${errorText(error)}`, 'error')
              return false
            }
          }}
        />
      }
    >
      <InboxChatThread
        today={today}
        items={query.messages.map((m) => ({
          id: m.id,
          mine: m.from === 'parent',
          author: m.author,
          text: m.text,
          at: istLocal(m.sentAt),
        }))}
      />
    </InboxChatScreen>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: pSpace.lg },
  list: { gap: pSpace.md },
  card: { gap: pSpace.sm },
  head: { gap: pSpace.xs },
  titleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: pSpace.sm,
  },
  when: { flexShrink: 1 },
})
