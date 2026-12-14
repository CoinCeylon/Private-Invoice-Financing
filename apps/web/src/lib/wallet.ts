/** Minimal CIP-30 surface used here, read directly from the extension injected into this page. */
export interface InstalledWallet {
  id: string
  name: string
}

export interface ConnectedWallet {
  address: string
  name: string
  lovelace: bigint
  signTx: (unsignedTransactionCbor: string) => Promise<string>
}

const testnetId = 0 // CIP-30: 0 is every test network (preprod and preview alike), 1 is mainnet.

interface Cip30Api {
  getNetworkId(): Promise<number>
  getChangeAddress(): Promise<string>
  getBalance(): Promise<string>
  signTx(tx: string, partialSign?: boolean): Promise<string>
}

type CardanoWindow = Window & { cardano?: Record<string, { name?: string; enable(): Promise<Cip30Api> }> }

function injectedWallets() {
  return (window as CardanoWindow).cardano ?? {}
}

function convertBits(data: number[], from: number, to: number): number[] {
  let accumulator = 0
  let bits = 0
  const result: number[] = []
  for (const value of data) {
    accumulator = (accumulator << from) | value
    bits += from
    while (bits >= to) {
      bits -= to
      result.push((accumulator >> bits) & ((1 << to) - 1))
    }
  }
  if (bits > 0) result.push((accumulator << (to - bits)) & ((1 << to) - 1))
  return result
}

function bech32Address(hex: string): string {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) throw new Error('The wallet returned an invalid Cardano address.')
  const bytes = hex.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16))
  const words = convertBits(bytes, 8, 5)
  const hrp = 'addr_test'
  const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
  const polymod = (values: number[]) => {
    const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
    let checksum = 1
    for (const value of values) {
      const top = checksum >>> 25
      checksum = ((checksum & 0x1ffffff) << 5) ^ value
      for (let i = 0; i < 5; i++) if ((top >>> i) & 1) checksum ^= generators[i]
    }
    return checksum >>> 0
  }
  const expand = [...hrp].map((char) => char.charCodeAt(0) >>> 5).concat([0], [...hrp].map((char) => char.charCodeAt(0) & 31))
  const mod = polymod([...expand, ...words, 0, 0, 0, 0, 0, 0]) ^ 1
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31)
  return `${hrp}1${[...words, ...checksum].map((word) => alphabet[word]).join('')}`
}

export async function installedWallets(): Promise<InstalledWallet[]> {
  return Object.entries(injectedWallets()).map(([id, wallet]) => ({ id, name: wallet.name || id }))
}

/**
 * Reads the lovelace from a CIP-30 `getBalance()` result: CBOR hex of a Cardano value, either a bare coin
 * (unsigned integer) or `[coin, multiasset]`. Only the leading coin is decoded; tokens are ignored.
 */
export function lovelaceFromBalance(cborHex: string): bigint {
  if (!/^(?:[0-9a-f]{2})+$/i.test(cborHex)) throw new Error('The wallet returned an invalid balance.')
  const bytes = cborHex.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16))
  let offset = 0
  // A definite (0x80-0x97) or indefinite (0x9f) array header wraps [coin, multiasset].
  if ((bytes[0] >= 0x80 && bytes[0] <= 0x97) || bytes[0] === 0x9f) offset = 1
  const head = bytes[offset]
  if (head === undefined || head >> 5 !== 0) throw new Error('The wallet returned an invalid balance.')
  const info = head & 0x1f
  if (info < 24) return BigInt(info)
  const length = { 24: 1, 25: 2, 26: 4, 27: 8 }[info]
  if (!length || offset + 1 + length > bytes.length) throw new Error('The wallet returned an invalid balance.')
  return bytes.slice(offset + 1, offset + 1 + length).reduce((value, byte) => (value << 8n) | BigInt(byte), 0n)
}

export function formatAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n
  const cents = (lovelace % 1_000_000n) / 10_000n
  return `${whole.toLocaleString('en-US')}.${cents.toString().padStart(2, '0')}`
}

export async function connectWallet({ id, name }: InstalledWallet): Promise<ConnectedWallet> {
  const extension = injectedWallets()[id]
  if (!extension) throw new Error(`${name} is not available in this browser tab. Reload after enabling the extension.`)
  const wallet = await extension.enable()
  if (await wallet.getNetworkId() !== testnetId) {
    throw new Error(`${name} is on mainnet. Switch it to the Cardano preprod test network and try again.`)
  }
  const [changeAddress, balance] = await Promise.all([wallet.getChangeAddress(), wallet.getBalance()])
  const address = bech32Address(changeAddress)
  return {
    address, name, lovelace: lovelaceFromBalance(balance),
    signTx: (unsignedTransactionCbor) => wallet.signTx(unsignedTransactionCbor, true),
  }
}
