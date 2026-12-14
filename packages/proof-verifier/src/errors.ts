// Maps whatever Midnight.js, the proof server or the circuit throws to the agreed ProofError codes.
import { ProofError } from "@invoice-veil/shared";

const circuitCodes = ["commitment-mismatch", "wrong-currency", "below-threshold"] as const;

const messages: Record<(typeof circuitCodes)[number], string> = {
  "commitment-mismatch": "The invoice fields do not match the registered commitment.",
  "wrong-currency": "The invoice currency does not match the threshold.",
  "below-threshold": "The approved amount is below the minimum required for proof.",
};

function describe(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (current instanceof Error) {
      parts.push(current.message);
      current = (current as { cause?: unknown }).cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join(" | ");
}

export function circuitError(code: (typeof circuitCodes)[number]): ProofError {
  return new ProofError(code, messages[code]);
}

/** Proof server problems happen while proving; everything after that is a submit failure. */
export function toProofError(error: unknown, stage: "proving" | "submitting"): ProofError {
  if (error instanceof ProofError) return error;
  const detail = describe(error);
  const circuitCode = circuitCodes.find((code) => detail.includes(code));
  if (circuitCode) return new ProofError(circuitCode, messages[circuitCode], detail);
  if (/not the expected contract type|deployed verifier key differs/i.test(detail)) {
    return new ProofError(
      "submit-failed",
      "The deployed Midnight contract does not match this proof circuit. Configure a matching contract address.",
      detail,
    );
  }
  if (stage === "proving" || /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|proof server|fetch failed/i.test(detail)) {
    return new ProofError("proof-server-unavailable", "The Midnight proof server could not be reached.", detail);
  }
  return new ProofError("submit-failed", "The proof could not be recorded on Midnight.", detail);
}
