import { describe, expect, it } from 'vitest'
import { formatAda, lovelaceFromBalance } from './wallet'

describe('wallet balance', () => {
  it('reads lovelace from a CIP-30 balance that is a bare coin', () => {
    expect(lovelaceFromBalance('00')).toBe(0n)
    expect(lovelaceFromBalance('17')).toBe(23n)
    expect(lovelaceFromBalance('1903e8')).toBe(1_000n)
    expect(lovelaceFromBalance('1b0000000271d94900')).toBe(10_500_000_000n)
  })

  it('reads the coin from a [coin, multiasset] balance and ignores tokens', () => {
    expect(lovelaceFromBalance('821a00989680a0')).toBe(10_000_000n)
    expect(lovelaceFromBalance('9f1a00989680a0ff')).toBe(10_000_000n)
  })

  it('refuses a balance that is not a CBOR coin', () => {
    expect(() => lovelaceFromBalance('zz')).toThrow()
    expect(() => lovelaceFromBalance('60')).toThrow()
    expect(() => lovelaceFromBalance('1b00')).toThrow()
  })

  it('formats lovelace as ADA with two decimals', () => {
    expect(formatAda(10_500_000_000n)).toBe('10,500.00')
    expect(formatAda(1_234_567n)).toBe('1.23')
    expect(formatAda(0n)).toBe('0.00')
  })
})
