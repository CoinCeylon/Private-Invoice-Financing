import { createHash } from "node:crypto";

export type RegistrationStatus = "not-built" | "built" | "submitted" | "confirmed" | "submission-ambiguous";
export type PledgeStatus = "not-built" | "built" | "submitted" | "confirmed" | "submission-ambiguous" | "rejected";

export interface RecoveryState {
  registrationStatus: RegistrationStatus;
  pledgeStatus: PledgeStatus;
  registrationTxId?: string;
  pledgeTxId?: string;
}

export type MempoolStatus = "unsupported" | "unknown" | "present" | "absent";

export interface RecoveryObservation {
  originalConfirmed: boolean;
  originalPending: boolean;
  originalIndexed: boolean;
  originalInvalid: boolean;
  originalAvailableUtxoRef: string | null;
  currentAvailableUtxoRef: string | null;
  minAdaShortfall: bigint | number | string;
  inputEvidenceAvailable: boolean;
  mempoolStatus: MempoolStatus;
}

export interface RecoveryEligibility {
  eligible: boolean;
  reasons: string[];
  review: string[];
}

export interface RecoveryPlan {
  kind: "pledge-recovery";
  version: 1;
  status: "planned" | "intent-persisted" | "submitted" | "confirmed" | "ambiguous" | "abandoned";
  network: "preprod";
  provider: string;
  invoiceKey: string;
  commitment: string;
  originalPledgeTxId: string;
  originalRegistryUtxoRef: string;
  replacementTxId: string;
  replacementCbor: string;
  replacementRequiredSigners: string[];
  validatorHash: string;
  blueprintSha256: string;
  scriptAddress: string;
  signerHashes: { supplier: string; lender: string };
  minAdaEvidence: { actual: string; required: string; shortfall: string };
  mempoolStatus: MempoolStatus;
  planHash: string;
  createdAt: string;
}

function canonical(value: unknown): string {
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Stable hash of a plan's immutable approval material. Timestamps and status are excluded. */
export function recoveryPlanHash(plan: Omit<RecoveryPlan, "planHash" | "createdAt" | "status"> | RecoveryPlan): string {
  const { planHash: _ignoredHash, createdAt: _ignoredCreatedAt, status: _ignoredStatus, ...immutable } = plan as RecoveryPlan;
  return createHash("sha256").update(canonical(immutable)).digest("hex");
}

export function recoveryEligibility(observation: RecoveryObservation): RecoveryEligibility {
  const reasons: string[] = [];
  const review: string[] = [];
  let shortfall = 0n;
  try { shortfall = BigInt(observation.minAdaShortfall); } catch { reasons.push("min-ada-shortfall-unreadable"); }
  if (observation.originalConfirmed) reasons.push("original-pledge-confirmed");
  if (observation.originalPending) reasons.push("original-pledge-pending");
  if (observation.originalIndexed) reasons.push("original-pledge-indexed");
  if (!observation.originalInvalid) reasons.push("original-invalidity-not-proven");
  if (shortfall <= 0n) reasons.push("no-positive-min-ada-shortfall");
  if (!observation.inputEvidenceAvailable) reasons.push("input-or-collateral-evidence-missing");
  if (!observation.originalAvailableUtxoRef || !observation.currentAvailableUtxoRef) reasons.push("available-utxo-unresolved");
  else if (observation.originalAvailableUtxoRef !== observation.currentAvailableUtxoRef) reasons.push("available-utxo-changed");
  if (observation.mempoolStatus === "present") reasons.push("original-pledge-present-in-mempool");
  if (observation.mempoolStatus === "unsupported" || observation.mempoolStatus === "unknown") {
    review.push("mempool-status-unavailable; perform a provider-specific final check before execution");
  }
  return { eligible: reasons.length === 0, reasons, review };
}

export function recoveryExecutionAuthorization(input: {
  liveTest: string | undefined;
  execute: boolean;
  approvedTxId: string | undefined;
  approvedPlanHash: string | undefined;
  plan: Pick<RecoveryPlan, "replacementTxId" | "planHash">;
}): { authorized: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (input.liveTest !== "true") reasons.push("CARDANO_LIVE_TEST=true-required");
  if (!input.execute) reasons.push("--execute-required");
  if (input.approvedTxId !== input.plan.replacementTxId) reasons.push("approved-replacement-tx-id-mismatch");
  if (input.approvedPlanHash !== input.plan.planHash) reasons.push("approved-plan-hash-mismatch");
  return { authorized: reasons.length === 0, reasons };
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
