import { Redirect } from 'expo-router'
import { Tabs } from 'expo-router/tabs'
import { useState } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ConsentGate } from '../../src/components/ConsentGate'
import { useChildren } from '../../src/data/children'
import { useUnreadCount } from '../../src/data/unread'
import { useT } from '../../src/i18n'
import { useOpenPendingLink } from '../../src/notificationTaps'
import { pColors } from '../../src/parentTheme'
import { usePrefs } from '../../src/store/prefs'
import { RoleProvider } from '../../src/ui'
import { BAR_MARGIN, FloatingTabBar, iconFor, TabBarSpaceContext, type FloatingTab } from '../../src/ui/parent'

type TabKey = 'index' | 'learning/index' | 'fees/index' | 'inbox/index'

/** The parent's four tabs, in the export's order (home_dashboard's floating nav). */
const TABS: ReadonlyArray<{ name: TabKey; labelKey: string; icon: FloatingTab['icon'] }> = [
  { name: 'index', labelKey: 'nav.home', icon: iconFor('home') },
  { name: 'learning/index', labelKey: 'nav.learning', icon: iconFor('menu_book') },
  { name: 'fees/index', labelKey: 'nav.fees', icon: iconFor('account_balance_wallet') },
  { name: 'inbox/index', labelKey: 'nav.inbox', icon: iconFor('mail') },
]

/**
 * Routes that stay in the navigator but out of the bar. Attendance is opened from Home (and by links and notification
 * taps), so it lights Home; Profile & settings (the old More path, kept so its links still land) and Privacy hide it.
 */
const HIDDEN = ['attendance/index', 'more/index', 'more/privacy/index'] as const
const LIGHTS_TAB: Readonly<Record<string, string>> = { 'attendance/index': 'index' }

/** The bar's height before it has been laid out: a 56 dp tab plus the bar's 4 dp padding. */
const BAR_ESTIMATE = 64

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
  const insets = useSafeAreaInsets()
  const [barHeight, setBarHeight] = useState(BAR_ESTIMATE)
  const tabs: FloatingTab[] = TABS.map(({ name, labelKey, icon }) => {
    const label = t(labelKey)
    const badge = name === 'inbox/index' && unread > 0 ? unread : undefined
    return {
      name,
      label,
      icon,
      badge,
      accessibilityLabel: badge ? t('unreadCount', { label, count: badge }) : label,
    }
  })
  return (
    <TabBarSpaceContext.Provider value={barHeight + BAR_MARGIN + insets.bottom}>
      <Tabs
        backBehavior="history"
        tabBar={(props) => (
          <FloatingTabBar {...props} tabs={tabs} lightsTab={LIGHTS_TAB} onHeight={(h) => h > 0 && setBarHeight(h)} />
        )}
        screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: pColors.surface } }}
      >
        {tabs.map(({ name, label }) => (
          <Tabs.Screen key={name} name={name} options={{ title: label }} />
        ))}
        {HIDDEN.map((name) => (
          <Tabs.Screen
            key={name}
            name={name}
            options={{ title: name === 'more/index' ? t('native.parent.profileTitle') : undefined }}
          />
        ))}
      </Tabs>
    </TabBarSpaceContext.Provider>
  )
}
