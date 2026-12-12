import { MeshTxBuilder, cst, getOutputMinLovelace, pubKeyAddress, resolveTxHash, serializeAddressObj } from "@meshsdk/core";
import type { Action, UTxO } from "@meshsdk/core";
import { RegistryError } from "@invoice-veil/shared";
import type { CardanoRegistry, UnsignedTx } from "@invoice-veil/shared";
import type { RegistryScript } from "./blueprint.js";
import { decodeDatum, encodeDatum, encodeRegister, encodeSpend, hex } from "./encoding.js";
import type { RegistryDatum, SpendAction } from "./encoding.js";
import type { BuildParameters, RegistryProvider } from "./provider.js";
import { uniqueRecord, toRegistryEntry, utxoRef as ref, validValue, valueFingerprint } from "./queries.js";
import type { TrustedParties } from "./queries.js";
import { listRegistryEvents } from "./events.js";
import type { ReconstructionCache } from "./events.js";
import { awaitTransactionConfirmation } from "./confirmations.js";
import { assembleSignedTransaction } from "./signing.js";

const ada = (utxo: UTxO) => BigInt(utxo.output.amount.find(asset => asset.unit === "lovelace")?.quantity ?? "0");

function validateParameters({ protocol, costModels }: BuildParameters) {
  if (![protocol.minFeeA, protocol.minFeeB, protocol.coinsPerUtxoSize, protocol.maxTxSize,
        protocol.maxValSize, protocol.collateralPercent, protocol.maxCollateralInputs]
        .every(value => Number.isSafeInteger(value) && value > 0) ||
      ![protocol.priceMem, protocol.priceStep].every(value => Number.isFinite(value) && value > 0) ||
      ![protocol.maxTxExMem, protocol.maxTxExSteps].every(value => /^[1-9][0-9]*$/.test(value)) ||
      costModels.length !== 3 || !costModels[2].length ||
      costModels.some(model => !Array.isArray(model) || !model.every(Number.isSafeInteger))) {
    throw new RegistryError("provider-unavailable", "Invalid Preprod protocol parameters or Plutus V3 cost model.");
  }
}

async function fromProvider<T>(query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    throw new RegistryError("provider-unavailable", "Cardano Preprod data or evaluation is unavailable.");
  }
}

/** Largest wallet outputs considered for funding one transaction, plus ADA-only outputs kept for collateral. */
const MAX_FUNDING_CANDIDATES = 100;
const MAX_COLLATERAL_CANDIDATES = 5;

export function unavailable(): never {
  throw new RegistryError("provider-unavailable", "This operation is outside the transaction-construction phase.");
}

export interface RegistryOptions {
  /**
   * The supplier and buyer keys this deployment registers with. When set, `getEntry`, the transition builders
   * and the registration pre-check ignore entries naming other keys, so an outsider's duplicate for the same
   * invoice key can neither block nor impersonate this deployment's entry.
   */
  trustedParties?: TrustedParties;
}

export function createRegistry(script: RegistryScript, provider: RegistryProvider, options: RegistryOptions = {}): CardanoRegistry {
  // Confirmed transactions already reconstructed by listEvents: the indexer polls it, and anyone can add
  // transactions to the script address, so each one is fetched in detail only once.
  const reconstructed: ReconstructionCache = new Map();

  async function lookup(invoiceKey: string) {
    const unit = script.policyId + invoiceKey;
    const outputs = await fromProvider(() => provider.fetchAddressUTxOs(script.address, unit));
    return uniqueRecord(script, outputs, invoiceKey, options.trustedParties);
  }

  async function build(
    next: RegistryDatum, signers: string[], redeemer: string, input?: UTxO,
  ): Promise<UnsignedTx> {
    const inlineDatum = encodeDatum(next);
    const requiredSigners = [...new Set(signers)];
    // The frozen methods expose role keys, with no explicit funding address.
    // Funding and change use the first required signer's enterprise address.
    const wallet = serializeAddressObj(pubKeyAddress(requiredSigners[0]), 0);
    const [parameters, walletUtxos] = await Promise.all([
      fromProvider(() => provider.parameters()),
      fromProvider(() => provider.fetchAddressUTxOs(wallet)),
    ]);
    validateParameters(parameters);
    const { protocol, costModels } = parameters;
    const registryAssets = input
      ? input.output.amount.filter(asset => asset.unit !== "lovelace").map(asset => ({ ...asset }))
      : [{ unit: script.policyId + next.invoiceKey, quantity: "1" }];
    const existingRegistryLovelace = input ? ada(input) : 0n;
    const minimumRegistryLovelace = BigInt(getOutputMinLovelace({
      address: script.address,
      amount: registryAssets,
      datum: { type: "Inline", data: { content: inlineDatum, type: "CBOR" } },
    }, protocol.coinsPerUtxoSize));
    const registryLovelace = existingRegistryLovelace > minimumRegistryLovelace
      ? existingRegistryLovelace : minimumRegistryLovelace;
    const registryAmount = [{ unit: "lovelace", quantity: registryLovelace.toString() }, ...registryAssets];
    const funds = new Map<string, UTxO>();
    for (const utxo of walletUtxos) {
      if (utxo.output.address !== wallet || !validValue(utxo)) {
        throw new RegistryError("provider-unavailable", "The provider returned invalid funding outputs.");
      }
      if (input && ref(input) === ref(utxo)) continue;
      if (utxo.output.scriptRef || utxo.output.scriptHash ||
          utxo.output.amount.some(asset => asset.unit.startsWith(script.policyId))) continue;
      const previous = funds.get(ref(utxo));
      if (previous && valueFingerprint(previous) !== valueFingerprint(utxo)) {
        throw new RegistryError("provider-unavailable", "The provider reported conflicting funding outputs.");
      }
      funds.set(ref(utxo), utxo);
    }
    // Others can send dust to the public wallet address. Coin selection and evaluation use only the largest
    // outputs (and a few ADA-only ones for collateral), so dust cannot slow down every transaction.
    if (funds.size > MAX_FUNDING_CANDIDATES) {
      const byAda = [...funds.values()].sort((a, b) => ada(a) > ada(b) ? -1 : ada(a) < ada(b) ? 1 : ref(a).localeCompare(ref(b)));
      const kept = [...byAda.slice(0, MAX_FUNDING_CANDIDATES),
        ...byAda.filter(utxo => utxo.output.amount.length === 1).slice(0, MAX_COLLATERAL_CANDIDATES)];
      funds.clear();
      for (const utxo of kept) funds.set(ref(utxo), utxo);
    }
    if (funds.size < 2) {
      throw new RegistryError("insufficient-funds", "Separate funding and ADA-only collateral outputs are required.");
    }
    const collateralChoices = [...funds.values()].filter(utxo => utxo.output.amount.length === 1)
      .sort((a, b) => ada(a) < ada(b) ? -1 : ada(a) > ada(b) ? 1 : ref(a).localeCompare(ref(b)));
    if (!collateralChoices.length) {
      throw new RegistryError("insufficient-funds", "No ADA-only collateral output is available.");
    }

    const tag = input ? "SPEND" : "MINT";
    const evaluate = async (cbor: string): Promise<Omit<Action, "data">[]> => {
      const tx = cst.deserializeTx(cbor);
      const txInputs = tx.body().inputs().values();
      const index = input ? txInputs.findIndex(txIn => txIn.transactionId() === input.input.txHash &&
        Number(txIn.index()) === input.input.outputIndex) : 0;
      const result = await fromProvider(() => provider.evaluate(cbor, [...funds.values(), ...(input ? [input] : [])]));
      const budget = result[0]?.budget;
      if (index < 0 || result.length !== 1 || result[0].tag !== tag || result[0].index !== index ||
          !budget || ![budget.mem, budget.steps].every(value => Number.isSafeInteger(value) && value > 0)) {
        throw new RegistryError("provider-unavailable", "The evaluator did not return the expected registry redeemer budget.");
      }
      if (BigInt(budget.mem) > BigInt(protocol.maxTxExMem) ||
          BigInt(budget.steps) > BigInt(protocol.maxTxExSteps)) {
        throw new RegistryError("submit-failed", "Registry execution exceeds transaction limits.");
      }
      return result;
    };

    for (const collateral of collateralChoices) {
      let evaluationError: unknown;
      const builder = new MeshTxBuilder({
        params: protocol,
        evaluator: {
          async evaluateTx(cbor) {
            try {
              return await evaluate(cbor);
            } catch (error) {
              evaluationError = error;
              throw new Error("Registry evaluation failed.");
            }
          },
        },
      }).setNetwork(costModels);
      const funding = [...funds.values()].filter(utxo => ref(utxo) !== ref(collateral));
      builder.selectUtxosFrom(funding)
        .txInCollateral(collateral.input.txHash, collateral.input.outputIndex, collateral.output.amount, wallet)
        .changeAddress(wallet);

      if (input) {
        builder.spendingPlutusScriptV3()
          .txIn(input.input.txHash, input.input.outputIndex, input.output.amount, script.address, 0)
          .txInScript(script.code).txInInlineDatumPresent().txInRedeemerValue(redeemer, "CBOR");
      } else {
        builder.mintPlutusScriptV3().mint("1", script.policyId, next.invoiceKey)
          .mintingScript(script.code).mintRedeemerValue(redeemer, "CBOR");
      }
      builder.txOut(script.address, registryAmount).txOutInlineDatumValue(inlineDatum, "CBOR");
      for (const signer of requiredSigners) builder.requiredSignerHash(signer);

      let cbor: string;
      try {
        cbor = await builder.complete();
      } catch (error) {
        if (evaluationError) throw evaluationError;
        if (error instanceof Error && /insufficient|utxo balance|input selection exhausted/i.test(error.message)) {
          // A different collateral reservation can leave more spendable value.
          continue;
        }
        throw new RegistryError("submit-failed", "Mesh could not balance or serialize the registry transaction.");
      }

      const tx = cst.deserializeTx(cbor);
      const minimumCollateral = (tx.body().fee() * BigInt(protocol.collateralPercent) + 99n) / 100n;
      if (ada(collateral) < minimumCollateral) continue;

      // Mesh evaluates provisional bodies during selection. Check this exact
      // unsigned body as well and ensure its encoded units cover the result.
      const [final] = await evaluate(cbor);
      const [encoded] = tx.witnessSet().redeemers()?.values() ?? [];
      if (!encoded || encoded.exUnits().mem() < BigInt(final.budget.mem) ||
          encoded.exUnits().steps() < BigInt(final.budget.steps)) {
        throw new RegistryError("submit-failed", "The final transaction does not cover the evaluated budget.");
      }
      return { cbor, txId: resolveTxHash(cbor), requiredSigners };
    }
    throw new RegistryError("insufficient-funds", "Insufficient funding or collateral for the balanced transaction.");
  }

  async function spend(invoiceKey: string, action: SpendAction, value?: string) {
    const redeemer = encodeSpend(action, value);
    const record = await lookup(hex(invoiceKey, 32, "Invoice key"));
    if (!record) throw new RegistryError("not-found", "No authenticated registry output was found.");
    const { datum, utxo } = record;
    const historical = await fromProvider(() => provider.fetchUTxOs(utxo.input.txHash, utxo.input.outputIndex));
    if (!historical.some(output => ref(output) === ref(utxo) && valueFingerprint(output) === valueFingerprint(utxo))) {
      throw new RegistryError("not-found", "The selected registry output could not be resolved.");
    }
    switch (action) {
      case "amend": return build({ ...datum, commitment: value!, version: datum.version + 1 }, [datum.buyer, datum.supplier], redeemer, utxo);
      case "pledge": return build({ ...datum, lender: value!, state: "Pledged" }, [datum.supplier, value!], redeemer, utxo);
      case "markDefaulted":
      case "close":
        if (!datum.lender) throw new RegistryError("missing-signature", "The registry output has no recorded lender.");
        return build({ ...datum, state: action === "close" ? "Closed" : "Defaulted" }, [datum.lender], redeemer, utxo);
      case "cancel":
        // The proposed Cancelled datum has no lender. The validator decides
        // whether this source is eligible for cancellation.
        return build({ ...datum, lender: null, state: "Cancelled" }, [datum.buyer, datum.supplier], redeemer, utxo);
    }
  }

  async function operation<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      throw new RegistryError("submit-failed", "Registry transaction construction failed.");
    }
  }
  return {
    register: input => operation(async () => {
      const datum: RegistryDatum = { ...input, lender: null, state: "Available", version: 0 };
      const redeemer = encodeRegister(datum);
      if (await lookup(datum.invoiceKey)) {
        throw new RegistryError("already-registered", "An authenticated registry output already exists.");
      }
      return build(datum, [datum.buyer], redeemer);
    }),
    amend: (key, commitment) => operation(() => spend(key, "amend", commitment)),
    pledge: (key, lender) => operation(() => spend(key, "pledge", lender)),
    markDefaulted: key => operation(() => spend(key, "markDefaulted")),
    close: key => operation(() => spend(key, "close")),
    cancel: key => operation(() => spend(key, "cancel")),
    submit: (tx, witnessSets) => operation(async () => {
      if (!provider.submitTx) {
        throw new RegistryError("provider-unavailable", "The provider does not support transaction submission.");
      }
      const parameters = await fromProvider(() => provider.parameters());
      validateParameters(parameters);
      const signed = assembleSignedTransaction(tx, witnessSets, parameters);
      const submitted = await fromProvider(() => provider.submitTx!(signed, tx.txId));
      if (submitted !== tx.txId) {
        throw new RegistryError("submit-failed", "The provider returned a different transaction ID.");
      }
      return { txId: tx.txId, submittedAt: new Date().toISOString() };
    }),
    awaitConfirmation: (txId, timeoutMs) => awaitTransactionConfirmation(provider, txId, timeoutMs),
    getEntry: invoiceKey => operation(async () => {
      const record = await lookup(hex(invoiceKey, 32, "Invoice key"));
      return record ? toRegistryEntry(record) : null;
    }),
    listEvents: afterSlot => listRegistryEvents(script, provider, afterSlot, reconstructed),
  };
}
