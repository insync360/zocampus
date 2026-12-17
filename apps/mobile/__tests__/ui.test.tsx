import { fireEvent, render, screen } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import { Button, EmptyState, RoleProvider, Text } from '../src/ui'
import { colors, roleAccent, theme, useAccent } from '../src/theme'

describe('theme', () => {
  it('holds the exact design tokens', async () => {
    expect(theme.colors).toEqual({
      ink: '#14213D',
      ink2: '#3D4663',
      ink3: '#6B7390',
      paper: '#FFFFFF',
      paper2: '#F4F6FB',
      line: '#E3E7F0',
      brand: '#4338CA',
      good: '#16A34A',
      warn: '#D97706',
      bad: '#DC2626',
    })
    expect(theme.radii).toEqual({ control: 8, card: 12, panel: 16 })
    expect(theme.sizes.control).toBe(48)
    expect(theme.modules).toEqual({
      admissions: { color: '#A21CAF', tint: '#FDF4FF' },
      students: { color: '#2563EB', tint: '#EFF6FF' },
      attendance: { color: '#0F766E', tint: '#F0FDFA' },
      academics: { color: '#6D28D9', tint: '#F5F3FF' },
      finance: { color: '#047857', tint: '#ECFDF5' },
      hr: { color: '#C2410C', tint: '#FFF7ED' },
      hostel: { color: '#4D7C0F', tint: '#F7FEE7' },
      communication: { color: '#BE123C', tint: '#FFF1F2' },
      operations: { color: '#4D7C0F', tint: '#F7FEE7' },
      reports: { color: '#475569', tint: '#F8FAFC' },
      ai: { color: '#4338CA', tint: '#EEF2FF' },
    })
    expect(theme.roleAccent).toEqual({
      principal: '#4338CA',
      teacher: '#0F766E',
      staff: '#0F766E',
      warden: '#0F766E',
      sales_executive: '#0F766E',
      parent: '#BE123C',
    })
  })

  it('maps each app role to its accent', async () => {
    expect(useAccent('principal')).toBe('#4338CA')
    expect(useAccent('teacher')).toBe('#0F766E')
    expect(useAccent('staff')).toBe('#0F766E')
    expect(useAccent('parent')).toBe('#BE123C')
  })
})

describe('Button', () => {
  it('primary uses role accent', async () => {
    await render(
      <RoleProvider role="teacher">
        <Button label="Mark attendance" onPress={() => undefined} />
      </RoleProvider>,
    )
    const style = StyleSheet.flatten(screen.getByRole('button', { name: 'Mark attendance' }).props.style)
    expect(style.backgroundColor).toBe('#0F766E')
  })

  it('falls back to the brand colour with no role', async () => {
    await render(<Button label="Go" onPress={() => undefined} />)
    expect(StyleSheet.flatten(screen.getByRole('button', { name: 'Go' }).props.style).backgroundColor).toBe(
      colors.brand,
    )
  })

  it('shows spinner and is disabled while loading', async () => {
    const onPress = jest.fn()
    await render(<Button label="Send" loading onPress={onPress} />)
    expect(screen.getByTestId('button-spinner')).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Send' })
    expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: true })
    await fireEvent.press(button)
    expect(onPress).not.toHaveBeenCalled()
  })

  it('calls onPress when enabled', async () => {
    const onPress = jest.fn()
    await render(<Button label="Send" onPress={onPress} />)
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }))
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('secondary and destructive keep their own colours', async () => {
    await render(
      <RoleProvider role="parent">
        <Button label="Cancel" tone="secondary" onPress={() => undefined} />
        <Button label="Delete" tone="destructive" onPress={() => undefined} />
      </RoleProvider>,
    )
    expect(StyleSheet.flatten(screen.getByRole('button', { name: 'Cancel' }).props.style).backgroundColor).toBe(
      colors.paper,
    )
    expect(StyleSheet.flatten(screen.getByRole('button', { name: 'Delete' }).props.style).backgroundColor).toBe(
      colors.bad,
    )
    expect(roleAccent.parent).toBe('#BE123C')
  })
})

describe('EmptyState', () => {
  it('renders its action', async () => {
    const onPress = jest.fn()
    await render(
      <EmptyState
        title="No homework yet"
        description="Posts show up here."
        action={{ label: 'Check again', onPress }}
      />,
    )
    expect(screen.getByText('No homework yet')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Check again' }))
    expect(onPress).toHaveBeenCalledTimes(1)
  })
})

describe('Text', () => {
  it('scales with system font size', async () => {
    await render(<Text>Hello</Text>)
    // allowFontScaling must not be switched off: undefined means React Native's default (on).
    expect(screen.getByText('Hello').props.allowFontScaling).not.toBe(false)
  })

  it('cannot be forced off by the kit components', async () => {
    await render(
      <>
        <Button label="B" onPress={() => undefined} />
        <EmptyState title="T" />
      </>,
    )
    expect(screen.getByText('B').props.allowFontScaling).not.toBe(false)
    expect(screen.getByText('T').props.allowFontScaling).not.toBe(false)
  })
})
