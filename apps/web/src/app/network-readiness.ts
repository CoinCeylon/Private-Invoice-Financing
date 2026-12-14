export type NetworkStatus = 'checking' | 'up' | 'down' | 'simulated' | 'unknown' | 'setup' | 'syncing' | 'funding' | 'binding'

export function midnightReadiness(value: { midnight: NetworkStatus; midnightWallet?: {
  phase?: string; proofReady?: boolean; contractReady?: boolean; contractError?: string
} | null }): NetworkStatus {
  if (value.midnight !== 'up') return value.midnight
  const wallet = value.midnightWallet
  if (wallet?.proofReady) return 'up'
  if (wallet?.phase === 'error' || wallet?.contractError) return 'down'
  if (wallet?.phase === 'unfunded') return 'funding'
  if (wallet?.phase === 'syncing') return 'syncing'
  if (wallet?.phase === 'ready' && !wallet.contractReady) return 'binding'
  return 'checking'
}
