import { RegistryError } from "@invoice-veil/shared";
import type { RegistryEvent, RegistryEventKind } from "@invoice-veil/shared";
import { cst, resolveTxHash } from "@meshsdk/core";
import type { RegistryScript } from "./blueprint.js";
import { encodeRegister, encodeSpend } from "./encoding.js";
import type { RegistryDatum } from "./encoding.js";
import type { AddressTransaction, RegistryProvider, TransactionRedeemer } from "./provider.js";
import { authenticateRecord, toRegistryEntry, utxoRef } from "./queries.js";

type ReconstructedEvent = { event: RegistryEvent; outputIndex: number; inputRef?: string };

function fail(message: string): never {
  throw new RegistryError("submit-failed", message);
}

function requireHistoryProvider(provider: RegistryProvider) {
  if (!provider.fetchLatestBlock || !provider.fetchAddressTransactions || !provider.fetchTransaction ||
      !provider.fetchTransactionIO || !provider.fetchTransactionRedeemers || !provider.fetchTransactionCbor) {
    throw new RegistryError("provider-unavailable", "The provider does not support registry history queries.");
  }
  return {
    latest: provider.fetchLatestBlock.bind(provider),
    history: provider.fetchAddressTransactions.bind(provider),
    transaction: provider.fetchTransaction.bind(provider),
    io: provider.fetchTransactionIO.bind(provider),
    redeemers: provider.fetchTransactionRedeemers.bind(provider),
    cbor: provider.fetchTransactionCbor.bind(provider),
  };
}

function sameProtected(current: RegistryDatum, next: RegistryDatum): boolean {
  return current.invoiceKey === next.invoiceKey && current.supplier === next.supplier &&
    current.buyer === next.buyer;
}

function classify(current: RegistryDatum, next: RegistryDatum): { kind: RegistryEventKind; redeemer: string } {
  if (!sameProtected(current, next)) fail("Registry transition changed protected identity fields.");
  if (current.state === "Available" && next.state === "Available" && current.lender === null &&
      next.lender === null && next.version === current.version + 1) {
    return { kind: "amended", redeemer: encodeSpend("amend", next.commitment) };
  }
  if (current.state === "Available" && next.state === "Pledged" && current.lender === null &&
      next.lender !== null && next.commitment === current.commitment && next.version === current.version) {
    return { kind: "pledged", redeemer: encodeSpend("pledge", next.lender) };
  }
  if (current.state === "Pledged" && next.state === "Defaulted" && current.lender !== null &&
      next.lender === current.lender && next.commitment === current.commitment && next.version === current.version) {
    return { kind: "defaulted", redeemer: encodeSpend("markDefaulted") };
  }
  if ((current.state === "Pledged" || current.state === "Defaulted") && next.state === "Closed" &&
      current.lender !== null && next.lender === current.lender && next.commitment === current.commitment &&
      next.version === current.version) {
    return { kind: "closed", redeemer: encodeSpend("close") };
  }
  if (current.state === "Available" && next.state === "Cancelled" && current.lender === null &&
      next.lender === null && next.commitment === current.commitment && next.version === current.version) {
    return { kind: "cancelled", redeemer: encodeSpend("cancel") };
  }
  return fail("Confirmed registry transaction contains an unsupported datum transition.");
}

function policyMint(cbor: string, txHash: string, policyId: string): Map<string, bigint> {
  try {
    if (resolveTxHash(cbor) !== txHash) fail("Transaction CBOR hash differs from its history identifier.");
    const mint = cst.deserializeTx(cbor).body().toCore().mint;
    const result = new Map<string, bigint>();
    for (const [asset, quantity] of mint ?? []) {
      const unit = String(asset);
      if (unit.startsWith(policyId)) result.set(unit.slice(policyId.length), quantity);
    }
    return result;
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    return fail("Confirmed registry transaction contains invalid CBOR.");
  }
}

function takeRedeemer(redeemers: TransactionRedeemer[], purpose: "mint" | "spend", data: string): void {
  const index = redeemers.findIndex(item => item.purpose === purpose && item.data === data);
  if (index < 0) fail("Registry transaction redeemer does not match its datum transition.");
  redeemers.splice(index, 1);
}

async function reconstruct(
  script: RegistryScript, provider: ReturnType<typeof requireHistoryProvider>, discovered: AddressTransaction,
): Promise<ReconstructedEvent[]> {
  const transaction = await provider.transaction(discovered.txHash);
  if (!transaction) fail("A discovered registry transaction is no longer available.");
  if (transaction.blockHeight !== discovered.blockHeight || transaction.txIndex !== discovered.txIndex ||
      transaction.blockTime !== discovered.blockTime) {
    fail("Registry transaction metadata changed during the anchored scan.");
  }
  // Phase-2-invalid transactions can mention the script through collateral but
  // did not perform the intended transition.
  if (!transaction.validContract) return [];

  const [io, allRedeemers, cbor] = await Promise.all([
    provider.io(discovered.txHash), provider.redeemers(discovered.txHash), provider.cbor(discovered.txHash),
  ]);
  if (!io || !cbor) fail("Confirmed registry transaction evidence is incomplete.");
  const inputs = new Map<string, ReturnType<typeof authenticateRecord>>();
  const outputs = new Map<string, ReturnType<typeof authenticateRecord>>();
  for (const utxo of io.inputs.filter(item => !item.collateral && !item.reference)) {
    const record = authenticateRecord(script, utxo);
    if (!record) continue;
    if (inputs.has(record.datum.invoiceKey)) fail("Registry transaction contains duplicate authenticated inputs.");
    inputs.set(record.datum.invoiceKey, record);
  }
  for (const utxo of io.outputs.filter(item => !item.collateral)) {
    const record = authenticateRecord(script, utxo);
    if (!record) continue;
    if (outputs.has(record.datum.invoiceKey)) fail("Registry transaction contains duplicate authenticated outputs.");
    outputs.set(record.datum.invoiceKey, record);
  }
  if (!inputs.size && !outputs.size) return [];

  const mints = policyMint(cbor, discovered.txHash, script.policyId);
  const redeemers = allRedeemers.filter(item => item.scriptHash === script.policyId);
  const events: ReconstructedEvent[] = [];
  const blockTime = new Date(transaction.blockTime * 1_000).toISOString();

  for (const [invoiceKey, current] of inputs) {
    if (!current) continue;
    const successor = outputs.get(invoiceKey);
    if (!successor) fail("Authenticated registry input has no successor output.");
    const transition = classify(current.datum, successor.datum);
    takeRedeemer(redeemers, "spend", transition.redeemer);
    outputs.delete(invoiceKey);
    events.push({ outputIndex: successor.utxo.input.outputIndex, inputRef: utxoRef(current.utxo), event: {
      kind: transition.kind, invoiceKey, txId: transaction.txHash, slot: transaction.slot,
      blockTime, entry: toRegistryEntry(successor),
    } });
  }

  for (const [invoiceKey, record] of outputs) {
    if (!record || record.datum.state !== "Available" || record.datum.lender !== null || record.datum.version !== 0) {
      fail("Registry registration output is not an initial Available datum.");
    }
    if (mints.get(invoiceKey) !== 1n) fail("Registry registration does not mint exactly one matching token.");
    takeRedeemer(redeemers, "mint", encodeRegister(record.datum));
    events.push({ outputIndex: record.utxo.input.outputIndex, event: {
      kind: "registered", invoiceKey, txId: transaction.txHash, slot: transaction.slot,
      blockTime, entry: toRegistryEntry(record),
    } });
  }

  if (inputs.size && mints.size || mints.size !== outputs.size || redeemers.some(item => item.purpose === "mint" || item.purpose === "spend")) {
    fail("Registry transaction has inconsistent policy minting or script redeemers.");
  }
  return events;
}

async function boundedMap<T, R>(values: T[], concurrency: number, run: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= values.length) return;
      results[index] = await run(values[index]);
    }
  }));
  return results;
}

export async function listRegistryEvents(
  script: RegistryScript, rawProvider: RegistryProvider, afterSlot = -1,
): Promise<RegistryEvent[]> {
  if (!Number.isSafeInteger(afterSlot) || afterSlot < -1) {
    throw new RegistryError("submit-failed", "Event cursor must be an absolute slot or -1.");
  }
  const provider = requireHistoryProvider(rawProvider);
  try {
    const anchor = await provider.latest();
    const history = await provider.history(script.address, anchor.height);
    const batches = await boundedMap(history, 4, row => reconstruct(script, provider, row));
    const positions = new Map(history.map(row => [row.txHash, row]));
    const ordered = batches.flat().sort((a, b) => {
      const ah = positions.get(a.event.txId)!;
      const bh = positions.get(b.event.txId)!;
      return ah.blockHeight - bh.blockHeight || ah.txIndex - bh.txIndex || a.outputIndex - b.outputIndex;
    });
    const identities = new Set<string>();
    const liveOutputs = new Set<string>();
    for (const { event, inputRef } of ordered) {
      const identity = `${event.txId}:${event.kind}`;
      if (identities.has(identity)) {
        fail("External registry batch collides under the frozen (txId, kind) event identity.");
      }
      identities.add(identity);
      if (inputRef) {
        if (!liveOutputs.delete(inputRef)) {
          fail("Registry history contains a missing or already-spent predecessor reference.");
        }
      }
      if (liveOutputs.has(event.entry.utxoRef)) {
        fail("Registry history contains a duplicate successor reference.");
      }
      liveOutputs.add(event.entry.utxoRef);
    }
    return ordered.map(item => item.event).filter(event => event.slot > afterSlot);
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    throw new RegistryError("provider-unavailable", "Registry history is unavailable or incomplete.");
  }
}
