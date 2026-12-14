import { describe, expect, it } from 'vitest'
import { midnightReadiness } from './network-readiness'

describe('Midnight sidebar readiness', () => {
  it('does not report Ready merely because providers respond', () => {
    expect(midnightReadiness({ midnight: 'up' })).toBe('checking')
    expect(midnightReadiness({ midnight: 'up', midnightWallet: { phase: 'syncing' } })).toBe('syncing')
    expect(midnightReadiness({ midnight: 'up', midnightWallet: { phase: 'unfunded' } })).toBe('funding')
    expect(midnightReadiness({ midnight: 'up', midnightWallet: { phase: 'ready', contractReady: false } })).toBe('binding')
    expect(midnightReadiness({ midnight: 'up', midnightWallet: { phase: 'ready', proofReady: true } })).toBe('up')
    expect(midnightReadiness({ midnight: 'down', midnightWallet: { proofReady: true } })).toBe('down')
  })
})
