import { RegistryError } from "@invoice-veil/shared";
import type { RegistryProvider } from "./provider.js";

const POLL_INTERVAL_MS = 2_000;

export async function awaitTransactionConfirmation(
  provider: RegistryProvider, txId: string, timeoutMs = 120_000,
): Promise<{ confirmed: boolean; slot: number | null }> {
  if (!/^[0-9a-f]{64}$/.test(txId)) {
    throw new RegistryError("submit-failed", "Transaction ID must be 32 bytes of lowercase hexadecimal.");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) {
    throw new RegistryError("submit-failed", "Confirmation timeout must be a non-negative integer.");
  }
  if (!provider.fetchTransaction) {
    throw new RegistryError("provider-unavailable", "The provider does not support transaction confirmation queries.");
  }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let transaction;
    try {
      const requestBudget = timeoutMs === 0 ? 1 : Math.max(1, deadline - Date.now());
      transaction = await provider.fetchTransaction(txId, requestBudget);
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      throw new RegistryError("provider-unavailable", "Transaction confirmation data is unavailable.");
    }
    if (transaction) {
      if (!transaction.validContract) {
        throw new RegistryError("script-rejected", "The confirmed transaction failed phase-2 script validation.");
      }
      return { confirmed: true, slot: transaction.slot };
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { confirmed: false, slot: null };
    try {
      await (provider.wait ? provider.wait(Math.min(POLL_INTERVAL_MS, remaining)) :
        new Promise(resolve => setTimeout(resolve, Math.min(POLL_INTERVAL_MS, remaining))));
    } catch {
      throw new RegistryError("provider-unavailable", "Confirmation polling was interrupted.");
    }
  }
}
