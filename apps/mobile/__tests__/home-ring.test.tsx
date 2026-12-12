import { render, screen } from '@testing-library/react-native'
import { AttendanceRing, ringEnd, ringOffset } from '../src/components/parent/homeRing'

describe('attendance ring', () => {
  it('draws the arc for the percentage and puts the end marker where the arc ends', () => {
    expect(ringOffset(100)).toBeCloseTo(0)
    expect(ringOffset(null)).toBeCloseTo(2 * Math.PI * 42)
    // A quarter turn from 12 o'clock (the box is rotated -90°, so unrotated it is 3 → 6 o'clock).
    const q = ringEnd(25)
    expect(q.x).toBeCloseTo(50)
    expect(q.y).toBeCloseTo(92)
  })

  it('is centred in its card and says the figure once', async () => {
    await render(
      <AttendanceRing pct={89} tone="warn" caption="This term" accessibilityLabel="Attendance: 89% · This term" />,
    )
    const ring = screen.getByTestId('attendance-ring')
    expect(ring.props.accessibilityLabel).toBe('Attendance: 89% · This term')
    expect(ring.props.accessibilityValue).toEqual({ min: 0, max: 100, now: 89 })
    const style = Object.assign({}, ...[ring.props.style].flat(Infinity).filter(Boolean))
    expect(style.alignSelf).toBe('center')
  })
})
