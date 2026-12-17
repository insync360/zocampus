import { Redirect } from 'expo-router'
import { Tabs } from 'expo-router/tabs'
import { useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  BedDouble,
  BookOpen,
  CalendarCheck,
  CircleUserRound,
  ClipboardList,
  GraduationCap,
  Presentation,
  Sun,
  UserPlus,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react-native'
import { useOutboxReporter } from '../../src/components/staff/outboxReports'
import { useMe } from '../../src/data/me'
import { useOutbox } from '../../src/data/staff/outbox'
import { STAFF_TABS, useSchoolStatus, useStaffTabs, type StaffRole, type TabName } from '../../src/data/staff/tabs'
import { useScript, useT } from '../../src/i18n'
import { useOpenPendingStaffLink } from '../../src/notificationTaps'
import { usePrefs } from '../../src/store/prefs'
import { roleAccent } from '../../src/theme'
import { RoleProvider, tabBarOptions } from '../../src/ui'

/** Every staff tab in route order, with the web's icons (src/components/shell/nav.ts). */
const ORDER: readonly TabName[] = [
  'today',
  'attendance',
  'class',
  'marks',
  'students',
  'academics',
  'people',
  'money',
  'admissions',
  'hostel',
  'me',
]

const ICONS: Record<TabName, LucideIcon> = {
  today: Sun,
  attendance: CalendarCheck,
  class: Presentation,
  marks: ClipboardList,
  students: GraduationCap,
  me: CircleUserRound,
  academics: BookOpen,
  people: Users,
  money: Wallet,
  admissions: UserPlus,
  hostel: BedDouble,
}

// Teachers, the principal and non-teaching staff: each role's tabs (src/data/staff/tabs.ts), in the role's accent.
export default function StaffLayout() {
  const role = usePrefs((s) => s.role)
  if (!role) return <Redirect href="/sign-in" />
  if (role === 'parent') return <Redirect href="/(parent)" />
  return (
    <RoleProvider role={role}>
      <StaffTabs role={role} />
    </RoleProvider>
  )
}

function StaffTabs({ role }: { role: StaffRole }) {
  const t = useT('shell')
  const script = useScript()
  const tabs = useStaffTabs(role)
  const status = useSchoolStatus()
  const me = useMe()
  // The offline outbox runs for the whole staff session: on start, back in the foreground, every 30 s while
  // anything waits, and after any answered call (src/data/staff/outbox.ts).
  useOutbox()
  // What the outbox couldn't send in the background is told to the person (a register someone else marked first, a
  // refusal, a write that waited too long).
  useOutboxReporter()
  // A tapped notification waits until the school's modules (and /v1/me's admissionsField, hostelBuildingIds) are known, so it never opens a tab that then hides.
  useOpenPendingStaffLink(tabs, (status.isSuccess || status.isError) && (me.isSuccess || me.isError))
  const { fontScale } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const accent = roleAccent[role]
  return (
    <Tabs screenOptions={tabBarOptions({ accent, script, fontScale, bottomInset: insets.bottom })}>
      {ORDER.map((name) => {
        const { route, labelKey } = STAFF_TABS[name]
        const Icon = ICONS[name]
        const label = t(labelKey)
        const shown = tabs.includes(name)
        return (
          <Tabs.Screen
            key={name}
            name={route}
            options={{
              title: label,
              tabBarAccessibilityLabel: label,
              // A tab the role doesn't have, or whose module the school switched off, isn't in the bar.
              href: shown ? undefined : null,
              tabBarIcon: ({ color, size }) => <Icon color={color} size={size} strokeWidth={2} />,
            }}
          />
        )
      })}
    </Tabs>
  )
}
