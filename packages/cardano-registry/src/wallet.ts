import { RegistryError } from "@invoice-veil/shared";
import type { Signer, UnsignedTx } from "@invoice-veil/shared";
import { AppWallet, deserializeAddress, pubKeyAddress, resolveTxHash, serializeAddressObj } from "@meshsdk/core";

const MNEMONIC_LENGTHS = new Set([12, 15, 18, 21, 24]);

/**
 * Headless testnet signer at CIP-1852 path m/1852'/1815'/0'/0/0.
 * It is intentionally network-free and returns only a partial witness set.
 */
export async function demoSigner(mnemonic: string): Promise<Signer> {
  try {
    if (typeof mnemonic !== "string") throw new Error("Invalid mnemonic");
    const words = mnemonic.trim().split(/\s+/);
    if (!MNEMONIC_LENGTHS.has(words.length) || words.some(word => !/^[a-z]+$/.test(word))) {
      throw new Error("Invalid mnemonic");
    }
    const wallet = new AppWallet({ networkId: 0, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = wallet.getEnterpriseAddress(0, 0);
    const keyHash = deserializeAddress(address).pubKeyHash;
    if (!keyHash || !/^[0-9a-f]{56}$/.test(keyHash) ||
        address !== serializeAddressObj(pubKeyAddress(keyHash), 0)) {
      throw new Error("Wallet identity mismatch");
    }
    return {
      keyHash,
      address,
      async sign(tx: UnsignedTx): Promise<string> {
        try {
          if (!tx || !/^(?:[0-9a-f]{2})+$/.test(tx.cbor) || resolveTxHash(tx.cbor) !== tx.txId) {
            throw new RegistryError("submit-failed", "The unsigned transaction identity is invalid.");
          }
          if (!tx.requiredSigners.includes(keyHash)) {
            throw new RegistryError("missing-signature", "This demo wallet is not a required transaction signer.");
          }
          // partialSign=true and returnFullTx=false are essential: the frozen
          // Signer contract returns a witness set, not another transaction.
          return await wallet.signTx(tx.cbor, true, false, 0, 0);
        } catch (error) {
          if (error instanceof RegistryError) throw error;
          throw new RegistryError("submit-failed", "The demo wallet could not sign the transaction.");
        }
      },
    };
  } catch {
    // Never include mnemonic words or SDK errors derived from them.
    throw new RegistryError("provider-unavailable", "A valid demo-wallet mnemonic is required.");
  }
}
