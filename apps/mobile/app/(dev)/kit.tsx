import { useState } from 'react'
import { View } from 'react-native'
import { colors, modules, roleAccent, status, type AppRole } from '../../src/theme'
import { Button, Card, EmptyState, ListRow, RoleProvider, Screen, Sheet, Tabs, Text, useToast } from '../../src/ui'

const ROLES: AppRole[] = ['parent', 'teacher', 'principal']
const TABS = [
  { key: 'today', label: 'Today' },
  { key: 'homework', label: 'Homework', count: 3 },
  { key: 'marks', label: 'Marks' },
] as const

function Swatch({ name, hex }: { name: string; hex: string }) {
  return (
    <View style={{ width: '31%', gap: 4 }}>
      <View style={{ height: 40, borderRadius: 8, backgroundColor: hex, borderWidth: 1, borderColor: colors.line }} />
      <Text variant="caption">{name}</Text>
      <Text variant="caption" tone="ink3">
        {hex}
      </Text>
    </View>
  )
}

export default function Kit() {
  const [role, setRole] = useState<AppRole>('parent')
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('today')
  const [sheet, setSheet] = useState(false)
  const [loading, setLoading] = useState(false)
  const toast = useToast()

  return (
    <RoleProvider role={role}>
      <Screen>
        <Text variant="title" accessibilityRole="header">
          Component kit
        </Text>
        <Text variant="body" tone="ink2">
          Development builds only. Role accent follows the buttons below.
        </Text>

        <Card style={{ gap: 12 }}>
          <Text variant="heading">Role</Text>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {ROLES.map((r) => (
              <View key={r} style={{ flexGrow: 1, flexBasis: '30%' }}>
                <Button label={r} tone={r === role ? 'primary' : 'secondary'} onPress={() => setRole(r)} />
              </View>
            ))}
          </View>
          <Text variant="caption" tone="ink3">
            Accent {roleAccent[role]}
          </Text>
        </Card>

        <Card style={{ gap: 12 }}>
          <Text variant="heading">Buttons</Text>
          <Button label="Mark attendance" onPress={() => toast.show('Attendance marked')} />
          <Button label="Secondary" tone="secondary" onPress={() => toast.show('Saved', 'info')} />
          <Button label="Delete draft" tone="destructive" onPress={() => toast.show('Could not delete', 'error')} />
          <Button
            label="Send"
            loading={loading}
            onPress={() => {
              setLoading(true)
              setTimeout(() => setLoading(false), 1500)
            }}
          />
          <Button label="Disabled" disabled onPress={() => undefined} />
        </Card>

        <Card style={{ gap: 4 }}>
          <Text variant="heading">Type</Text>
          <Text variant="display">₹6,20,000</Text>
          <Text variant="title">Title 22</Text>
          <Text variant="heading">Heading 17</Text>
          <Text variant="body">Body 15. Plus Jakarta Sans scales with the phone's font size.</Text>
          <Text variant="label">Label 14</Text>
          <Text variant="caption" tone="ink3">
            Caption 12
          </Text>
          <Text script="devanagari">नमस्ते, अभिभावक</Text>
          <Text script="kannada">ನಮಸ್ಕಾರ, ಪೋಷಕರೇ</Text>
        </Card>

        <Card>
          <Tabs tabs={TABS} active={tab} onChange={setTab} />
          <ListRow
            title="Rahul Sharma"
            subtitle="10-A · Roll 12"
            trailing={
              <Text variant="label" tone="good">
                Present
              </Text>
            }
            onPress={() => setSheet(true)}
          />
          <ListRow
            title="Ananya Sharma"
            subtitle="6-B · Roll 7"
            trailing={
              <Text variant="label" tone="bad">
                Absent
              </Text>
            }
          />
        </Card>

        <Card>
          <EmptyState
            title="No homework yet"
            description="Posts from the class teacher show up here."
            action={{ label: 'Check again', onPress: () => toast.show('Checked again', 'info') }}
          />
        </Card>

        <Card style={{ gap: 12 }}>
          <Text variant="heading">Neutrals and status</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {(['ink', 'ink2', 'ink3', 'paper2', 'line', 'brand'] as const).map((k) => (
              <Swatch key={k} name={k} hex={colors[k]} />
            ))}
            {(['good', 'warn', 'bad'] as const).map((k) => (
              <Swatch key={k} name={k} hex={status[k].color} />
            ))}
          </View>
          <Text variant="heading">Modules</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {Object.entries(modules).map(([k, m]) => (
              <Swatch key={k} name={k} hex={m.color} />
            ))}
          </View>
        </Card>
      </Screen>
      <Sheet visible={sheet} onClose={() => setSheet(false)} title="Rahul Sharma">
        <Text variant="body" tone="ink2">
          Bottom sheet: the phone version of the web app's side panel.
        </Text>
        <View style={{ marginTop: 16 }}>
          <Button
            label="Add remark"
            onPress={() => {
              setSheet(false)
              toast.show('Remark added')
            }}
          />
        </View>
      </Sheet>
    </RoleProvider>
  )
}
