export type RegistrationStatus = "not-built" | "built" | "submitted" | "confirmed" | "submission-ambiguous";
export type PledgeStatus = "not-built" | "built" | "submitted" | "confirmed" | "submission-ambiguous" | "rejected";

export interface RecoveryState {
  registrationStatus: RegistrationStatus;
  pledgeStatus: PledgeStatus;
  registrationTxId?: string;
  pledgeTxId?: string;
}

/**
 * Derive independent lifecycle state without mutating the on-disk manifest.
 * A legacy pledgeTxId with no confirmation is intentionally ambiguous: the
 * old smoke command did not persist enough evidence to safely retry it.
 */
export function normalizeRecoveryState(manifest: Record<string, unknown>): RecoveryState {
  const registrationConfirmed = Boolean((manifest.registrationConfirmation as { confirmed?: unknown } | undefined)?.confirmed);
  const pledgeConfirmed = Boolean((manifest.pledgeConfirmation as { confirmed?: unknown } | undefined)?.confirmed);
  const status = typeof manifest.status === "string" ? manifest.status : "";
  const registrationTxId = typeof manifest.registrationTxId === "string" ? manifest.registrationTxId : undefined;
  const pledgeTxId = typeof manifest.pledgeTxId === "string" ? manifest.pledgeTxId : undefined;

  let registrationStatus: RegistrationStatus = "not-built";
  if (registrationConfirmed || status === "registration-confirmed" || status === "passed") registrationStatus = "confirmed";
  else if (registrationTxId && ["registration-submitted", "pending-reconciliation"].includes(status)) registrationStatus = "submission-ambiguous";
  else if (registrationTxId) registrationStatus = "built";

  let pledgeStatus: PledgeStatus = "not-built";
  if (pledgeConfirmed || status === "passed") pledgeStatus = "confirmed";
  else if (pledgeTxId) pledgeStatus = "submission-ambiguous";
  else if (manifest.pledgeUnsigned) pledgeStatus = "built";

  return { registrationStatus, pledgeStatus, ...(registrationTxId ? { registrationTxId } : {}), ...(pledgeTxId ? { pledgeTxId } : {}) };
}

export function canSubmitPledge(state: RecoveryState): { allowed: boolean; reason: string } {
  if (state.pledgeStatus === "confirmed") return { allowed: false, reason: "pledge-already-confirmed" };
  if (state.pledgeStatus === "submission-ambiguous") return { allowed: false, reason: "pledge-submission-ambiguous" };
  if (state.pledgeStatus === "submitted") return { allowed: false, reason: "pledge-submission-pending" };
  if (state.pledgeStatus === "rejected") return { allowed: false, reason: "pledge-rejected-requires-explicit-recovery" };
  return { allowed: state.pledgeStatus === "built", reason: state.pledgeStatus === "built" ? "recorded-unsigned-pledge" : "pledge-not-built" };
}
