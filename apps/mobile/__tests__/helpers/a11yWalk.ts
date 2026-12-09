// The accessibility floor, checked on the rendered tree (lane 3d): every element a finger can press has a role, a name
// TalkBack can read, and a touch target of at least 48 dp (its declared height, or its one wrapper's, plus hitSlop).
// Jest has no layout, so the size check reads what the styles declare: a target that only gets its height from its text
// fails, because at the default font size it is shorter than 48 dp.
import { StyleSheet, type ViewStyle } from 'react-native'
import type { TestInstance } from 'test-renderer'

export const MIN_TARGET = 48

type Slop = number | { top?: number; bottom?: number; left?: number; right?: number } | null | undefined

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)

function slopOf(hitSlop: Slop): { v: number; h: number } {
  if (typeof hitSlop === 'number') return { v: hitSlop * 2, h: hitSlop * 2 }
  if (!hitSlop) return { v: 0, h: 0 }
  return { v: (hitSlop.top ?? 0) + (hitSlop.bottom ?? 0), h: (hitSlop.left ?? 0) + (hitSlop.right ?? 0) }
}

function styleOf(node: TestInstance): ViewStyle {
  return (StyleSheet.flatten(node.props.style) ?? {}) as ViewStyle
}

const declaredHeight = (s: ViewStyle) => Math.max(num(s.height) ?? 0, num(s.minHeight) ?? 0)
const declaredWidth = (s: ViewStyle) => {
  const w = Math.max(num(s.width) ?? 0, num(s.minWidth) ?? 0)
  return w || null
}

/** The text TalkBack would read for a node with no label of its own. */
export function textOf(node: TestInstance | string): string {
  if (typeof node === 'string') return node
  return node.children.map(textOf).join(' ').replace(/\s+/g, ' ').trim()
}

function isHidden(node: TestInstance): boolean {
  for (let n: TestInstance | null = node; n; n = n.parent) {
    if (
      n.props.accessibilityElementsHidden ||
      n.props.importantForAccessibility === 'no-hide-descendants' ||
      n.props['aria-hidden']
    )
      return true
  }
  return false
}

/** A host element a finger can press: a Pressable's View, a pressable Text, or a native switch. */
export function isPressable(node: TestInstance): boolean {
  if (node.type === 'RCTSwitch' || node.type === 'AndroidSwitch') return true
  if (node.type === 'Text') return typeof node.props.onPress === 'function'
  return typeof node.props.onClick === 'function'
}

/** Every failure on the tree under root, one line each ("button "Close": target 20 dp, needs 48"). */
export function a11yFailures(root: TestInstance | null): string[] {
  if (!root) return ['nothing rendered']
  const failures: string[] = []
  for (const node of root.queryAll(isPressable)) {
    if (isHidden(node)) continue
    const role = (node.props.accessibilityRole ?? node.props.role) as string | undefined
    const label =
      ((node.props.accessibilityLabel ?? node.props['aria-label']) as string | undefined)?.trim() || textOf(node)
    const name = `${role ?? 'no-role'} "${label || '?'}"`
    if (!role || role === 'none') failures.push(`${name}: no accessibilityRole`)
    if (!label) failures.push(`${name}: no label`)
    // Native switches bring Android's own 48 dp touch target.
    if (node.type === 'RCTSwitch' || node.type === 'AndroidSwitch') continue
    const style = styleOf(node)
    const slop = slopOf(node.props.hitSlop as Slop)
    let height = declaredHeight(style)
    if (!height) {
      // A Pressable that wraps one View (ListRow) takes that View's height.
      const only =
        node.children.length === 1 && typeof node.children[0] !== 'string' ? (node.children[0] as TestInstance) : null
      if (only && only.type === 'View') height = declaredHeight(styleOf(only))
    }
    if (height + slop.v < MIN_TARGET) failures.push(`${name}: target ${height + slop.v} dp high, needs ${MIN_TARGET}`)
    const width = declaredWidth(style)
    if (width !== null && width + slop.h < MIN_TARGET)
      failures.push(`${name}: target ${width + slop.h} dp wide, needs ${MIN_TARGET}`)
  }
  return failures
}
