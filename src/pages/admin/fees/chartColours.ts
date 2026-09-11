import type { PaymentMode } from '@/mock'

/**
 * Categorical colours for payment modes, in slot order (the donut draws the modes in this order).
 * Validated with the dataviz palette checker on the paper surface (#ffffff): adjacent CVD ΔE ≥ 9.1 and
 * normal vision ≥ 19.6, and both ring wrap pairs (cheque ↔ UPI, DD ↔ UPI) pass. Card, cash and cheque sit
 * below 3:1 contrast, so the chart always ships with a table of the values. Colour follows the mode, never its rank.
 * (Chart-only colours: the design tokens have no categorical palette yet.)
 */
export const MODE_ORDER: PaymentMode[] = ['upi', 'netbanking', 'card', 'cash', 'cheque', 'dd']
export const MODE_COLOUR: Record<PaymentMode, string> = {
  upi: '#2a78d6',
  netbanking: '#eb6834',
  card: '#1baf7a',
  cash: '#eda100',
  cheque: '#e87ba4',
  dd: '#008300',
}

/** Single-series fee charts use the Finance module colour (passes the checker on paper). */
export const FIN = 'var(--color-fin)'

/**
 * Single series for modules whose own colour fails the checker's chroma floor (Attendance #0F766E, Reports #475569):
 * the UPI slot's blue, which passes on paper.
 */
export const SERIES_BLUE = MODE_COLOUR.upi
