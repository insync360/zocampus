import { Redirect } from 'expo-router'
import { Tabs } from 'expo-router/tabs'
import { BookOpen, CalendarCheck, Ellipsis, House, Inbox, Wallet, type LucideIcon } from 'lucide-react-native'
import { ConsentGate } from '../../src/components/ConsentGate'
import { useChildren } from '../../src/data/children'
import { useUnreadCount } from '../../src/data/unread'
import { useScript, useT } from '../../src/i18n'
import { useOpenPendingLink } from '../../src/notificationTaps'
import { usePrefs } from '../../src/store/prefs'
import { colors, fontFamily, roleAccent } from '../../src/theme'
import { RoleProvider } from '../../src/ui'

type TabKey = 'index' | 'attendance/index' | 'fees/index' | 'inbox/index' | 'learning/index' | 'more/index'

/** The parent's six tabs, in order, with the web's icons (src/components/shell/nav.ts). */
const TABS: ReadonlyArray<{ name: TabKey; labelKey: string; Icon: LucideIcon }> = [
  { name: 'index', labelKey: 'nav.home', Icon: House },
  { name: 'attendance/index', labelKey: 'nav.attendance', Icon: CalendarCheck },
  { name: 'fees/index', labelKey: 'nav.fees', Icon: Wallet },
  { name: 'inbox/index', labelKey: 'nav.inbox', Icon: Inbox },
  { name: 'learning/index', labelKey: 'nav.learning', Icon: BookOpen },
  { name: 'more/index', labelKey: 'nav.more', Icon: Ellipsis },
]

export default function ParentLayout() {
  const role = usePrefs((s) => s.role)
  if (!role) return <Redirect href="/sign-in" />
  if (role !== 'parent') return <Redirect href="/(staff)" />
  return (
    <RoleProvider role="parent">
      <ConsentGate>
        <ParentTabs />
      </ConsentGate>
    </RoleProvider>
  )
}

function ParentTabs() {
  const t = useT('shell')
  const unread = useUnreadCount()
  const { children, status } = useChildren()
  // A tapped notification waits here until the children are known, so its child can be checked.
  useOpenPendingLink(children, status === 'ready')
  const script = useScript()
  const accent = roleAccent.parent
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: accent,
        tabBarInactiveTintColor: colors.ink3,
        tabBarStyle: { backgroundColor: colors.paper, borderTopColor: colors.line },
        tabBarLabelStyle: { fontFamily: fontFamily[script].semibold, fontSize: 11 },
        sceneStyle: { backgroundColor: colors.paper2 },
      }}
    >
      {TABS.map(({ name, labelKey, Icon }) => {
        const label = t(labelKey)
        const badge = name === 'inbox/index' && unread > 0 ? unread : undefined
        return (
          <Tabs.Screen
            key={name}
            name={name}
            options={{
              title: label,
              tabBarLabel: label,
              tabBarAccessibilityLabel: badge ? t('unreadCount', { label, count: badge }) : label,
              tabBarBadge: badge === undefined ? undefined : badge > 99 ? '99+' : badge,
              tabBarBadgeStyle: { backgroundColor: accent, color: colors.paper },
              tabBarIcon: ({ color, size }) => <Icon color={color} size={size} strokeWidth={2} />,
            }}
          />
        )
      })}
      {/* Opened from More, not a tab of its own. */}
      <Tabs.Screen name="more/privacy/index" options={{ tabBarButton: () => null }} />
    </Tabs>
  )
}
