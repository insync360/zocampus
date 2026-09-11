import type { PaymentMode } from '@/mock'

/**
 * Categorical colours for payment modes, in slot order (the donut draws the modes in this order). They are the
 * categorical chart tokens in src/index.css (--color-chart-1 … 6), validated with the dataviz palette checker on paper:
 * adjacent CVD ΔE ≥ 9.1 and normal vision ≥ 19.6, and both ring wrap pairs (cheque ↔ UPI, DD ↔ UPI) pass. Card, cash and
 * cheque sit below 3:1 contrast, so the chart always ships with a table of the values. Colour follows the mode, never its rank.
 */
export const MODE_ORDER: PaymentMode[] = ['upi', 'netbanking', 'card', 'cash', 'cheque', 'dd']
export const MODE_COLOUR: Record<PaymentMode, string> = {
  upi: 'var(--color-chart-1)',
  netbanking: 'var(--color-chart-2)',
  card: 'var(--color-chart-3)',
  cash: 'var(--color-chart-4)',
  cheque: 'var(--color-chart-5)',
  dd: 'var(--color-chart-6)',
}

/** Single-series fee charts use the Finance module colour (passes the checker on paper). */
export const FIN = 'var(--color-fin)'

/**
 * Single series for modules whose own colour fails the checker's chroma floor (Attendance #0F766E, Reports #475569):
 * chart slot 1 (blue), which passes on paper.
 */
export const SERIES_BLUE = 'var(--color-chart-1)'
