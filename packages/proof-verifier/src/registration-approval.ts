export const REGISTRATION_CONFIRMATION = "REGISTER_NIGHT_ON_PREVIEW";

export interface RegistrationApproval {
  id: string;
  utxoFingerprint: string;
  expiresAt: number;
}

export function requireRegistrationApproval(
  approval: RegistrationApproval | undefined,
  planId: unknown,
  confirmation: unknown,
  currentFingerprint: string,
  now = Date.now(),
): void {
  if (!approval || typeof planId !== "string" || approval.id !== planId ||
      confirmation !== REGISTRATION_CONFIRMATION || approval.expiresAt <= now ||
      approval.utxoFingerprint !== currentFingerprint) {
    throw new Error("Registration approval is missing, expired, or the NIGHT UTxOs have changed. Request a new plan.");
  }
}
