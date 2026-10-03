import { describe, expect, it } from 'vitest'
import { planLabel, planPrice } from '../platform'

// The console's Plan column and Plan tile (src/pages/platform). Prices are integer paise in the API and the database.
describe('the plan as the console shows it', () => {
  const row = { plan: 'monthly' as const, monthlyPricePaise: 1_000_000, isDemo: false }

  it('shows ₹10,000 for 10,00,000 paise (Test School B), never the paise as rupees', () => {
    expect(planPrice(row)).toBe('₹10,000')
    expect(planLabel(row)).toBe('₹10,000 / month · Monthly')
  })

  it('annual prepay', () => {
    expect(planLabel({ plan: 'annual', monthlyPricePaise: 900_000, isDemo: false })).toBe('₹9,000 / month · Annual')
  })

  it('no plan recorded: the demo school says Demo, any other school Not recorded', () => {
    expect(planPrice({ plan: null, monthlyPricePaise: null, isDemo: true })).toBe('—')
    expect(planLabel({ plan: null, monthlyPricePaise: null, isDemo: true })).toBe('Demo')
    expect(planLabel({ plan: null, monthlyPricePaise: null, isDemo: false })).toBe('Not recorded')
  })
})
