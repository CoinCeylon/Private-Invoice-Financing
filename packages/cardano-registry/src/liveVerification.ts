import type { RegistryEvent } from "@invoice-veil/shared";
import type { RecoveryPlan } from "./recovery.js";
import type { ValidationEvidence } from "./evaluator.js";
import { cst, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import type { UTxO } from "@meshsdk/core";
import type { RegistryScript } from "./blueprint.js";
import type { BuildParameters } from "./provider.js";
import { authenticateRecord, utxoRef, valueFingerprint } from "./queries.js";
import { encodeDatum, encodeSpend } from "./encoding.js";
import { decodeCstOutput } from "./ledgerDiagnostics.js";

/** Mesh uses a dummy change and 1000 ADA fee for provisional evaluation.
 * Balance this diagnostic candidate from real inputs before sending it to Ogmios.
 * No datum, script, redeemer, input or signer is replaced.
 */
export function balancePledgeEvaluation(cbor: string, inputs: UTxO[], parameters: BuildParameters, script: RegistryScript): string {
  const tx = cst.deserializeTx(cbor);
  const core = tx.toCore();
  const body = core.body;
  const consumed = body.inputs.map(input => inputs.find(row => row.input.txHash === input.txId &&
    row.input.outputIndex === input.index));
  if (consumed.some(input => !input)) throw new Error("Evaluation input is unresolved.");
  const registry = consumed.find(input => input!.output.address === script.address)!;
  const record = registry && authenticateRecord(script, registry);
  if (!record || body.outputs.filter(output => output.address === script.address).length !== 1)
    throw new Error("Evaluation registry input/output is ambiguous.");
  const output = body.outputs.find(output => output.address === script.address)!;
  const p = parameters.protocol;
  const fee = BigInt(p.minFeeA * p.maxTxSize + p.minFeeB +
    Math.ceil(Number(p.maxTxExMem) * p.priceMem + Number(p.maxTxExSteps) * p.priceStep));
  const assets = new Map<string, bigint>();
  let coins = -fee - output.value.coins;
  for (const input of consumed) for (const asset of input!.output.amount) {
    if (asset.unit === "lovelace") coins += BigInt(asset.quantity);
    else assets.set(asset.unit, (assets.get(asset.unit) ?? 0n) + BigInt(asset.quantity));
  }
  for (const [unit, quantity] of output.value.assets ?? []) assets.set(unit, (assets.get(unit) ?? 0n) - quantity);
  for (const [unit, quantity] of assets) {
    if (quantity < 0n) throw new Error("Negative evaluation change.");
    if (quantity === 0n) assets.delete(unit);
  }
  if (coins <= 0n) throw new Error("Insufficient evaluation funds.");
  const change = { address: serializeAddressObj(pubKeyAddress(record.datum.supplier), 0) as typeof output.address,
    value: { coins, assets: assets as NonNullable<typeof output.value.assets> } };
  return cst.Transaction.fromCore({ ...core, body: { ...body, fee, outputs: [output, change] } }).toCbor();
}

/** Checks the exact provisional body sent to evaluation, using current ledger UTxOs.
 * Evaluation permits provisional execution budgets; this is not submission readiness.
 */
export function verifyPledgeContext(cbor: string, script: RegistryScript, current: UTxO,
  available: UTxO[], parameters: BuildParameters, failedIndex: number) {
  const checks: Record<string, boolean> = {};
  try {
    const record = authenticateRecord(script, current);
    if (!record) throw new Error("Unauthenticated input");
    const tx = cst.deserializeTx(cbor);
    const body = tx.body();
    const core = body.toCore();
    const witnesses = tx.witnessSet();
    const inputs = [...core.inputs].sort((a, b) => String(a.txId).localeCompare(String(b.txId)) || a.index - b.index);
    const refs = inputs.map(input => `${input.txId}#${input.index}`);
    const byRef = new Map(available.map(input => [utxoRef(input), input]));
    const consumed = refs.map(ref => byRef.get(ref));
    checks.registryInput = refs[failedIndex] === utxoRef(current) && new Set(refs).size === refs.length &&
      core.inputs.every((input, index) => `${input.txId}#${input.index}` === refs[index]);
    checks.currentDatum = record.datum.state === "Pledged" && consumed.some(input =>
      input && utxoRef(input) === utxoRef(current) && valueFingerprint(input) === valueFingerprint(current));
    const redeemers = witnesses.redeemers()?.values() ?? [];
    checks.pledgeRedeemer = redeemers.length === 1 && redeemers[0].tag() === 0 &&
      Number(redeemers[0].index()) === failedIndex &&
      redeemers[0].data().toCbor() === encodeSpend("pledge", record.datum.lender!);
    const scripts = witnesses.plutusV3Scripts()?.values() ?? [];
    checks.reviewedValidator = scripts.length === 1 && String(scripts[0].hash()) === script.policyId &&
      !witnesses.plutusV1Scripts() && !witnesses.plutusV2Scripts() && !witnesses.nativeScripts();
    checks.inlineDatum = !!current.output.plutusData && !witnesses.plutusData();
    const expectedSigners = [...new Set([record.datum.supplier, record.datum.lender!])].sort();
    checks.signers = JSON.stringify([...(core.requiredExtraSignatures ?? [])].sort()) === JSON.stringify(expectedSigners);
    const outputs = body.outputs().map(output => decodeCstOutput(output, parameters.protocol.coinsPerUtxoSize));
    const successors = outputs.filter(output => output.address === script.address);
    checks.successorDatum = successors.length === 1 &&
      successors[0].inlineDatum === encodeDatum(record.datum);
    checks.minimumAda = outputs.every(output => BigInt(output.difference) >= 0n);
    checks.noMint = !core.mint?.size;
    checks.simpleBody = !(core.referenceInputs?.length) && !(core.certificates?.length) &&
      !(core.withdrawals?.length) && core.validityInterval === undefined &&
      !core.mint?.size && !core.donation && !core.proposalProcedures?.length && !core.votingProcedures?.length &&
      !core.collateralReturn && core.totalCollateral === undefined;
    const wallet = serializeAddressObj(pubKeyAddress(record.datum.supplier), 0);
    checks.funding = consumed.every(input => input && (utxoRef(input) === utxoRef(current) ||
      (input.output.address === wallet && !input.output.plutusData && !input.output.scriptRef && !input.output.scriptHash)));
    const collateral = (core.collaterals ?? []).map(input => byRef.get(`${input.txId}#${input.index}`));
    checks.collateral = collateral.length > 0 && collateral.length <= parameters.protocol.maxCollateralInputs &&
      collateral.every(input => input && !refs.includes(utxoRef(input)) && input.output.address === wallet &&
        input.output.amount.length === 1 && input.output.amount[0].unit === "lovelace" &&
        !input.output.plutusData && !input.output.scriptRef && !input.output.scriptHash) &&
      collateral.reduce((sum, input) => sum + BigInt(input?.output.amount[0].quantity ?? 0), 0n) * 100n >=
        core.fee * BigInt(parameters.protocol.collateralPercent);
    const balance = new Map<string, bigint>();
    for (const input of consumed) for (const asset of input?.output.amount ?? [])
      balance.set(asset.unit, (balance.get(asset.unit) ?? 0n) + BigInt(asset.quantity));
    for (const output of outputs) for (const asset of output.assets)
      balance.set(asset.unit, (balance.get(asset.unit) ?? 0n) - BigInt(asset.quantity));
    balance.set("lovelace", (balance.get("lovelace") ?? 0n) - core.fee);
    checks.valueConservation = consumed.every(Boolean) && [...balance.values()].every(quantity => quantity === 0n);
    const unit = script.policyId + record.datum.invoiceKey;
    checks.tokenConservation = consumed.flatMap(input => input?.output.amount ?? [])
      .filter(asset => asset.unit.startsWith(script.policyId)).reduce((sum, asset) =>
        sum + (asset.unit === unit ? BigInt(asset.quantity) : 100n), 0n) === 1n &&
      outputs.flatMap(output => output.assets).filter(asset => asset.unit.startsWith(script.policyId))
        .reduce((sum, asset) => sum + (asset.unit === unit ? BigInt(asset.quantity) : 100n), 0n) === 1n;
    const p = parameters.protocol;
    const conservativeFee = BigInt(p.minFeeA * p.maxTxSize + p.minFeeB +
      Math.ceil(Number(p.maxTxExMem) * p.priceMem + Number(p.maxTxExSteps) * p.priceStep));
    checks.sizeAndFee = cbor.length / 2 <= p.maxTxSize && core.fee >= conservativeFee;
  } catch { checks.decodableContext = false; }
  return { checks, valid: Object.keys(checks).length >= 14 && Object.values(checks).every(Boolean),
    failedConditions: Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name) };
}

export function pledgeAcceptance(structured: boolean, context: boolean, unchanged: boolean, history: boolean) {
  return structured && context && unchanged && history;
}

export interface RecoveryJournalEvidence {
  status?: string;
  planHash?: string;
  replacementTxId?: string;
  pledgedUtxoRef?: string;
}

export interface RecoveryManifestEvidence {
  invoiceKey: string;
  pledgeTxId: string;
  availableUtxoRef: string;
}

export function verifyConfirmedRecoveryEvidence(
  plan: RecoveryPlan, journal: RecoveryJournalEvidence, manifest: RecoveryManifestEvidence,
): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (plan.status !== "planned") reasons.push("recovery-plan-status-not-planned");
  if (journal.status !== "confirmed") reasons.push("recovery-journal-not-confirmed");
  if (!journal.planHash || journal.planHash !== plan.planHash) reasons.push("recovery-journal-plan-hash-mismatch");
  if (!journal.replacementTxId || journal.replacementTxId !== plan.replacementTxId) {
    reasons.push("recovery-journal-replacement-mismatch");
  }
  if (!journal.pledgedUtxoRef || !journal.pledgedUtxoRef.startsWith(`${plan.replacementTxId}#`)) {
    reasons.push("recovery-journal-pledged-utxo-mismatch");
  }
  if (manifest.pledgeTxId !== plan.originalPledgeTxId) reasons.push("manifest-original-pledge-mismatch");
  if (manifest.pledgeTxId === plan.replacementTxId) reasons.push("original-and-replacement-pledge-are-identical");
  if (manifest.availableUtxoRef !== plan.originalRegistryUtxoRef) reasons.push("manifest-available-utxo-mismatch");
  return { valid: reasons.length === 0, reasons };
}

export interface SecondPledgeEvidence {
  structured?: ValidationEvidence;
  errorCode: string;
  errorDetail?: string;
  evaluator: string | undefined;
  capturedEvaluation: boolean;
  currentUtxoRef: string;
  evaluatedInputRefs: string[];
  redeemers: Array<{ purpose: string; index: string | number }>;
}

const disallowedFailure = /unknowninputs?|unknownoutputreference|alreadyspent|spentinput|missing(?:datum|redeemer|requiredscripts?|costmodel)|invalid(?:transaction|executionbudget)|insufficient|collateral|unsupportedera|rate[- ]?limit|authentication|timeout|network|malformed/i;

export function structuredFailureIdentifier(detail: string | undefined): string | null {
  const match = detail?.match(/Script(?:Execution)?Failure|ScriptFailures|PlutusV[123]?Failure|ValidatorFailure|Phase[\s-]*2[\s-]*(?:Failure|Validation|Rejection)/i);
  return match?.[0] ?? null;
}

export function verifyGenuineSecondPledgeEvidence(evidence: SecondPledgeEvidence): { valid: boolean; reasons: string[]; category: string } {
  const reasons: string[] = [];
  const detail = evidence.errorDetail ?? "";
  if (evidence.errorCode !== "script-rejected") reasons.push("error-is-not-structured-script-rejection");
  if (!/ogmios/i.test(evidence.evaluator ?? "")) reasons.push("evaluation-provider-is-not-ogmios");
  if (!evidence.capturedEvaluation) reasons.push("exact-transaction-was-not-evaluated");
  if (!evidence.evaluatedInputRefs.includes(evidence.currentUtxoRef)) reasons.push("current-pledged-utxo-not-evaluated");
  if (!evidence.redeemers.some(item => item.purpose.toLowerCase() === "spend" &&
      ((typeof item.index === "number" && Number.isSafeInteger(item.index) && item.index >= 0) || /^\d+$/.test(String(item.index))))) {
    reasons.push("spend-redeemer-pointer-not-proven");
  }
  const structured = evidence.structured;
  if (!structured || structured.provider !== "ogmios" || structured.method !== "evaluateTransaction" ||
      ![200, 400].includes(structured.httpStatus) || structured.correlationMatches !== true ||
      structured.rpcCode !== 3010 || structured.failures.length !== 1 ||
      structured.failures.some(failure => failure.code !== 3012 || failure.purpose !== "spend" ||
        !Number.isSafeInteger(failure.index) || failure.index < 0 ||
        evidence.evaluatedInputRefs[failure.index] !== evidence.currentUtxoRef ||
        !evidence.redeemers.some(redeemer => redeemer.purpose.toLowerCase() === "spend" &&
          Number(redeemer.index) === failure.index))) reasons.push("correlated-registry-validation-failure-missing");
  return { valid: reasons.length === 0, reasons, category: reasons.length ? "invalid-evidence" : "structured-phase-2-validator" };
}

export function verifyHistoricalPledgeEvents(
  events: RegistryEvent[], invoiceKey: string, registrationTxId: string, pledgeTxId: string,
  rejectedOriginalTxId: string, secondPledgeTxId: string, registrationSlot: number,
): { valid: boolean; reasons: string[]; invoiceEvents: RegistryEvent[] } {
  const reasons: string[] = [];
  const invoiceEvents = events.filter(event => event.invoiceKey === invoiceKey);
  const registrations = invoiceEvents.filter(event => event.kind === "registered");
  const pledges = invoiceEvents.filter(event => event.kind === "pledged");
  if (invoiceEvents.length !== 2) reasons.push("invoice-event-count-is-not-two");
  if (registrations.length !== 1 || registrations[0]?.txId !== registrationTxId) reasons.push("registration-event-mismatch");
  if (pledges.length !== 1 || pledges[0]?.txId !== pledgeTxId) reasons.push("pledge-event-mismatch");
  const registration = registrations[0];
  const pledge = pledges[0];
  if (registration && registration.slot !== registrationSlot) reasons.push("registration-slot-mismatch");
  if (registration && registration.entry.state !== "Available") reasons.push("registration-state-mismatch");
  if (pledge && pledge.entry.state !== "Pledged") reasons.push("pledge-state-mismatch");
  if (registration && pledge && pledge.slot <= registration.slot) reasons.push("ledger-order-mismatch");
  if (invoiceEvents.some(event => event.txId === rejectedOriginalTxId)) reasons.push("rejected-original-has-event");
  if (invoiceEvents.some(event => event.txId === secondPledgeTxId)) reasons.push("second-pledge-attempt-has-event");
  return { valid: reasons.length === 0, reasons, invoiceEvents };
}
