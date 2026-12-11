import { describe, expect, it } from 'vitest'
import { formatAda, lovelaceOf } from './wallet'

describe('wallet balance', () => {
  it('reads lovelace from the asset list and ignores tokens', () => {
    expect(lovelaceOf([{ unit: 'abc123', quantity: '5' }, { unit: 'lovelace', quantity: '10500000000' }])).toBe(10_500_000_000n)
    expect(lovelaceOf([])).toBe(0n)
  })

  it('formats lovelace as ADA with two decimals', () => {
    expect(formatAda(10_500_000_000n)).toBe('10,500.00')
    expect(formatAda(1_234_567n)).toBe('1.23')
    expect(formatAda(0n)).toBe('0.00')
  })
})
