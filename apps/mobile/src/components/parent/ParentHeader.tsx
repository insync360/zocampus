import { router } from 'expo-router'
import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { useChildren, useSelectedChild } from '../../data/children'
import { useMe } from '../../data/me'
import { useSchoolToday } from '../../data/today'
import { useUnreadCount } from '../../data/unread'
import { useT } from '../../i18n'
import { pColors, pSizes, pSpace } from '../../parentTheme'
import { Avatar, IconButton, iconFor, PText } from '../../ui/parent'
import { ApplyLeaveSheet } from '../ApplyLeaveSheet'
import { ChildPickerSheet } from '../ChildSwitcher'

/** Where the avatar goes: Profile & settings (the old More route, kept so its links and tests still land). */
export const PROFILE_ROUTE = '/(parent)/more'

/** "Good morning" before noon, "Good afternoon" until 5 pm, then "Good evening" (the phone's clock, as staff Today). */
export function greetingKey(hour: number): string {
  if (hour < 12) return 'native.parent.greeting.morning'
  if (hour < 17) return 'native.parent.greeting.afternoon'
  return 'native.parent.greeting.evening'
}

/** "Rahul · 10-A": the first name and the class, as the export's switcher. */
export function childLine(name: string, section: string | null): string {
  const first = name.trim().split(/\s+/)[0] ?? name
  return section ? `${first} · ${section}` : first
}

export interface ParentHeaderProps {
  /** The bell's count. Defaults to the Inbox's unread count (circulars and teachers' messages). */
  bellCount?: number
  /** What the bell opens. Defaults to the Inbox, where those unread items are cleared. */
  onBellPress?: () => void
  /** Clock for the greeting (tests). */
  now?: () => Date
}

/**
 * The common header on the parent tab screens (home_dashboard and the other tab exports): the child's avatar (opens
 * Profile & settings), a greeting over the child switcher "Name · Class ▾", an Apply-leave button that opens the
 * ApplyLeaveSheet for the selected child, and the notifications bell with its count. At a large font the greeting and
 * the name wrap; the buttons keep their 48 dp size and never move off screen.
 */
export function ParentHeader({ bellCount, onBellPress, now = () => new Date() }: ParentHeaderProps) {
  const t = useT('shell')
  const core = useT('parentCore')
  const { children } = useChildren()
  const { child } = useSelectedChild()
  const me = useMe()
  const today = useSchoolToday()
  const unread = useUnreadCount()
  const [picking, setPicking] = useState(false)
  const [leaving, setLeaving] = useState(false)
  // The sheet mounts the first time it is asked for (it carries a form, a mutation and toasts), then stays mounted so
  // it can slide away.
  const [leaveMounted, setLeaveMounted] = useState(false)

  const count = bellCount ?? unread
  const bellLabel = count > 0 ? t('notificationsUnread', { count }) : t('notifications')
  const canSwitch = children.length > 1 && !!child
  const avatarName = child?.name ?? me.data?.user.name ?? ''
  const ChevronDown = iconFor('expand_more')

  const line = child ? childLine(child.name, child.sectionLabel) : (me.data?.user.name ?? '')
  return (
    <View style={styles.header} testID="parent-header">
      <View style={styles.who}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('native.parent.profileTitle')}
          onPress={() => router.push(PROFILE_ROUTE)}
          style={styles.avatar}
          testID="header-avatar"
        >
          <Avatar name={avatarName} size={44} />
        </Pressable>
        <View style={styles.texts}>
          <PText variant="bodySm" tone="variant">
            {t(greetingKey(now().getHours()))}
          </PText>
          {canSwitch ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('viewingChild', { child: child.name })}
              onPress={() => setPicking(true)}
              hitSlop={{ top: 4, bottom: 4 }}
              style={styles.switcher}
            >
              <PText variant="title" style={styles.name}>
                {line}
              </PText>
              <ChevronDown color={pColors.onSurfaceVariant} size={pSizes.iconSm} strokeWidth={2} />
            </Pressable>
          ) : line ? (
            <PText variant="title" accessibilityRole="header">
              {line}
            </PText>
          ) : null}
        </View>
      </View>
      <View style={styles.actions}>
        <IconButton
          icon={iconFor('add')}
          tone="accent"
          label={child ? t('native.parent.applyLeaveFor', { child: child.name }) : core('applyLeave')}
          disabled={!child || !today}
          onPress={() => {
            setLeaveMounted(true)
            setLeaving(true)
          }}
          testID="header-apply-leave"
        />
        <IconButton
          icon={iconFor('notifications')}
          label={bellLabel}
          badge={count}
          onPress={onBellPress ?? (() => router.push('/(parent)/inbox'))}
          testID="header-bell"
        />
      </View>
      <ChildPickerSheet visible={picking} onClose={() => setPicking(false)} />
      {leaveMounted && child && today ? (
        <ApplyLeaveSheet
          visible={leaving}
          onClose={() => setLeaving(false)}
          child={child}
          today={today}
          defaultFrom={today}
          defaultTo={today}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: pSpace.md,
    paddingTop: pSpace.md,
    paddingBottom: pSpace.xs,
  },
  who: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: pSpace.md },
  avatar: { minWidth: pSizes.control, minHeight: pSizes.control, alignItems: 'center', justifyContent: 'center' },
  texts: { flex: 1, minWidth: 0 },
  switcher: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: pSpace.xs,
    minHeight: pSizes.control - 8,
    paddingVertical: 4,
  },
  name: { flexShrink: 1 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: pSpace.sm, flexShrink: 0 },
})
