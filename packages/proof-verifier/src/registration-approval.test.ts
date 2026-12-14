import { describe, expect, it } from "vitest";
import { REGISTRATION_CONFIRMATION, requireRegistrationApproval } from "./registration-approval.js";

describe("Preview NIGHT registration approval", () => {
  const approval = { id: "plan-1", utxoFingerprint: "night-utxo-set", expiresAt: 1_000 };
  it("requires the exact plan, confirmation and unchanged UTxOs before signing", () => {
    expect(() => requireRegistrationApproval(approval, "plan-1", REGISTRATION_CONFIRMATION, "night-utxo-set", 999)).not.toThrow();
    for (const [plan, confirmation, fingerprint, now] of [
      ["wrong", REGISTRATION_CONFIRMATION, "night-utxo-set", 999],
      ["plan-1", "yes", "night-utxo-set", 999],
      ["plan-1", REGISTRATION_CONFIRMATION, "changed", 999],
      ["plan-1", REGISTRATION_CONFIRMATION, "night-utxo-set", 1_000],
    ] as const) {
      expect(() => requireRegistrationApproval(approval, plan, confirmation, fingerprint, now)).toThrow("approval");
    }
    expect(() => requireRegistrationApproval(undefined, "plan-1", REGISTRATION_CONFIRMATION, "night-utxo-set", 999)).toThrow("approval");
  });
});
