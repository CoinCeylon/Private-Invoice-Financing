/**
 * CIP-30 wallet connection through Mesh `BrowserWallet`. Mesh is loaded on first use so it stays out of the main bundle.
 * The wallet is read-only here: address and balance. Signing stays on the server-side test wallets (docs/interfaces.md).
 */
export interface InstalledWallet {
  id: string
  name: string
}

export interface ConnectedWallet {
  address: string
  name: string
  lovelace: bigint
}

const testnetId = 0 // CIP-30: 0 is every test network (preprod and preview alike), 1 is mainnet.

const loadMesh = () => import('@meshsdk/core')

export async function installedWallets(): Promise<InstalledWallet[]> {
  const { BrowserWallet } = await loadMesh()
  return BrowserWallet.getInstalledWallets().map(({ id, name }) => ({ id, name }))
}

export function lovelaceOf(assets: Array<{ unit: string; quantity: string }>): bigint {
  const lovelace = assets.find(({ unit }) => unit === 'lovelace')
  return lovelace ? BigInt(lovelace.quantity) : 0n
}

export function formatAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n
  const cents = (lovelace % 1_000_000n) / 10_000n
  return `${whole.toLocaleString('en-US')}.${cents.toString().padStart(2, '0')}`
}

export async function connectWallet({ id, name }: InstalledWallet): Promise<ConnectedWallet> {
  const { BrowserWallet } = await loadMesh()
  const wallet = await BrowserWallet.enable(id)
  if (await wallet.getNetworkId() !== testnetId) {
    throw new Error(`${name} is on mainnet. Switch it to the Cardano preprod test network and try again.`)
  }
  const [address, assets] = await Promise.all([wallet.getChangeAddress(), wallet.getBalance()])
  return { address, name, lovelace: lovelaceOf(assets) }
}
