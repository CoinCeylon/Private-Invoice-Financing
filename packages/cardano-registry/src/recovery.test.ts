import assert from "node:assert/strict";
import { test } from "node:test";
import { canSubmitPledge, normalizeRecoveryState } from "./recovery.js";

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
