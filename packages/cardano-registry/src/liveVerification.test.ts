import assert from "node:assert/strict";
import { test } from "node:test";
import { parseValidationFailure } from "./evaluator.js";
import { structuredFailureIdentifier, verifyConfirmedRecoveryEvidence, verifyGenuineSecondPledgeEvidence, verifyHistoricalPledgeEvents } from "./liveVerification.js";

const hash = (character: string, length = 64) => character.repeat(length);
const plan = {
  kind: "pledge-recovery" as const, version: 1 as const, status: "planned" as const, network: "preprod" as const,
  provider: "demeter", invoiceKey: hash("a"), commitment: hash("b"), originalPledgeTxId: hash("c"),
  originalRegistryUtxoRef: `${hash("d")}#0`, replacementTxId: hash("e"), replacementCbor: "00",
  replacementRequiredSigners: [hash("f", 56), hash("1", 56)], validatorHash: hash("2", 56), blueprintSha256: hash("3"),
  scriptAddress: "addr_test1script", signerHashes: { supplier: hash("4", 56), lender: hash("5", 56) },
  minAdaEvidence: { actual: "1", required: "2", shortfall: "1" }, mempoolStatus: "unsupported" as const,
  planHash: hash("6"), createdAt: new Date(0).toISOString(),
};

test("confirmed recovery journal must identify the replacement, not the failed original", () => {
  const manifest = { invoiceKey: plan.invoiceKey, pledgeTxId: plan.originalPledgeTxId, availableUtxoRef: plan.originalRegistryUtxoRef };
  assert.equal(verifyConfirmedRecoveryEvidence(plan, { status: "confirmed", planHash: plan.planHash,
    replacementTxId: plan.replacementTxId, pledgedUtxoRef: `${plan.replacementTxId}#0` }, manifest).valid, true);
  assert.equal(verifyConfirmedRecoveryEvidence(plan, { status: "confirmed", planHash: plan.planHash,
    replacementTxId: plan.originalPledgeTxId }, manifest).valid, false);
});

test("only structured Ogmios validator failure with the current spend is accepted", () => {
  const accepted = verifyGenuineSecondPledgeEvidence({ errorCode: "script-rejected",
    structured: parseValidationFailure({ code: 3010, data: [{ validator: { purpose: "spend", index: 0 },
      error: { code: 3012, data: { validationError: "synthetic fixture", traces: [] } } }] }, 400)!,
    errorDetail: '{"failure":"ScriptExecutionFailure","validator":"spend:1"}', evaluator: "ogmios",
    capturedEvaluation: true, currentUtxoRef: "tx#0", evaluatedInputRefs: ["tx#0"], redeemers: [{ purpose: "spend", index: 0 }] });
  assert.equal(accepted.valid, true);
  assert.equal(structuredFailureIdentifier('{"failure":"ScriptExecutionFailure"}'), "ScriptExecutionFailure");
  assert.equal(verifyGenuineSecondPledgeEvidence({ errorCode: "script-rejected", errorDetail: "ScriptExecutionFailure",
    evaluator: "ogmios", capturedEvaluation: false, currentUtxoRef: "tx#0", evaluatedInputRefs: [], redeemers: [] }).valid, false);
  assert.equal(verifyGenuineSecondPledgeEvidence({ errorCode: "script-rejected", errorDetail: "UnknownInputs",
    evaluator: "ogmios", capturedEvaluation: true, currentUtxoRef: "tx#0", evaluatedInputRefs: ["tx#0"], redeemers: [{ purpose: "spend", index: 0 }] }).valid, false);
});

test("historical verification rejects false-positive event histories and accepts the genuine transition", () => {
  const registration = { kind: "registered" as const, invoiceKey: plan.invoiceKey, txId: hash("7"), slot: 10,
    blockTime: new Date(0).toISOString(), entry: { invoiceKey: plan.invoiceKey, commitment: plan.commitment,
      supplier: hash("4", 56), buyer: hash("8", 56), lender: null, state: "Available" as const, version: 0, utxoRef: "reg#0" } };
  const pledge = { ...registration, kind: "pledged" as const, txId: plan.replacementTxId, slot: 20,
    entry: { ...registration.entry, lender: hash("5", 56), state: "Pledged" as const, utxoRef: "pledge#0" } };
  assert.equal(verifyHistoricalPledgeEvents([registration, pledge], plan.invoiceKey, registration.txId,
    pledge.txId, plan.originalPledgeTxId, hash("9"), 10).valid, true);
  assert.equal(verifyHistoricalPledgeEvents([registration, pledge, { ...pledge, txId: hash("9") }], plan.invoiceKey,
    registration.txId, pledge.txId, plan.originalPledgeTxId, hash("9"), 10).valid, false);
});
