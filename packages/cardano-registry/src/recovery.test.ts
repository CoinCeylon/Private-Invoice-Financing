import assert from "node:assert/strict";
import { test } from "node:test";
import { canSubmitPledge, normalizeRecoveryState, recoveryEligibility, recoveryExecutionAuthorization,
  recoveryPlanHash } from "./recovery.js";

test("legacy manifest with a pledge transaction is never retried automatically", () => {
  const state = normalizeRecoveryState({
    status: "failed", registrationTxId: "a".repeat(64), pledgeTxId: "b".repeat(64),
    registrationConfirmation: { confirmed: true }, error: { code: "script-rejected" },
  });
  assert.equal(state.registrationStatus, "confirmed");
  assert.equal(state.pledgeStatus, "submission-ambiguous");
  assert.deepEqual(canSubmitPledge(state), { allowed: false, reason: "pledge-submission-ambiguous" });
});

test("confirmed pledge and failed pledge remain independent from registration", () => {
  const confirmed = normalizeRecoveryState({ status: "registration-confirmed", registrationConfirmation: { confirmed: true },
    pledgeTxId: "b".repeat(64), pledgeConfirmation: { confirmed: true } });
  assert.equal(confirmed.registrationStatus, "confirmed");
  assert.equal(confirmed.pledgeStatus, "confirmed");
  assert.equal(canSubmitPledge(confirmed).allowed, false);

  const built = normalizeRecoveryState({ status: "pledge-built", registrationConfirmation: { confirmed: true }, pledgeUnsigned: { cbor: "00" } });
  assert.deepEqual(canSubmitPledge(built), { allowed: true, reason: "recorded-unsigned-pledge" });
});

const eligibleObservation = {
  originalConfirmed: false,
  originalPending: false,
  originalIndexed: false,
  originalInvalid: true,
  originalAvailableUtxoRef: `${"a".repeat(64)}#0`,
  currentAvailableUtxoRef: `${"a".repeat(64)}#0`,
  minAdaShortfall: 133610n,
  inputEvidenceAvailable: true,
  mempoolStatus: "unsupported" as const,
};

test("recovery eligibility requires ledger-invalid evidence and unchanged authenticated UTxO", () => {
  const result = recoveryEligibility(eligibleObservation);
  assert.equal(result.eligible, true);
  assert.deepEqual(result.reasons, []);
  assert.match(result.review[0], /mempool-status-unavailable/);

  assert.equal(recoveryEligibility({ ...eligibleObservation, originalIndexed: true }).eligible, false);
  assert.equal(recoveryEligibility({ ...eligibleObservation, currentAvailableUtxoRef: `${"b".repeat(64)}#0` }).eligible, false);
  assert.equal(recoveryEligibility({ ...eligibleObservation, originalInvalid: false }).eligible, false);
});

test("404-only or zero-shortfall observations cannot authorize replacement", () => {
  const result = recoveryEligibility({ ...eligibleObservation, originalInvalid: false, minAdaShortfall: 0n });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes("original-invalidity-not-proven"));
  assert.ok(result.reasons.includes("no-positive-min-ada-shortfall"));
});

test("recovery plan hash is deterministic and approval is exact", () => {
  const plan = {
    kind: "pledge-recovery" as const, version: 1 as const, network: "preprod" as const,
    provider: "demeter", invoiceKey: "1".repeat(64), commitment: "2".repeat(64),
    originalPledgeTxId: "3".repeat(64), originalRegistryUtxoRef: `${"4".repeat(64)}#0`,
    replacementTxId: "5".repeat(64), replacementCbor: "00", validatorHash: "6".repeat(56),
    replacementRequiredSigners: ["8".repeat(56), "9".repeat(56)],
    blueprintSha256: "7".repeat(64), scriptAddress: "addr_test1...",
    signerHashes: { supplier: "8".repeat(56), lender: "9".repeat(56) },
    minAdaEvidence: { actual: "1", required: "2", shortfall: "1" }, mempoolStatus: "unsupported" as const,
  };
  const first = recoveryPlanHash({ ...plan, status: "planned", createdAt: "2020-01-01T00:00:00.000Z" });
  const second = recoveryPlanHash({ ...plan, status: "abandoned", createdAt: "2030-01-01T00:00:00.000Z" });
  assert.equal(first, second);
  assert.equal(recoveryExecutionAuthorization({ liveTest: "false", execute: false,
    approvedTxId: plan.replacementTxId, approvedPlanHash: first, plan: { ...plan, planHash: first } }).authorized, false);
  assert.equal(recoveryExecutionAuthorization({ liveTest: "true", execute: true,
    approvedTxId: plan.replacementTxId, approvedPlanHash: first, plan: { ...plan, planHash: first } }).authorized, true);
  assert.equal(recoveryExecutionAuthorization({ liveTest: "true", execute: true,
    approvedTxId: "f".repeat(64), approvedPlanHash: first, plan: { ...plan, planHash: first } }).authorized, false);
});
