/**
 * A refusal by the Cardano registry (docs/interfaces.md § 6, code `already-financed`).
 * It is not a validation problem: the invoice is already pledged, so nothing may change in the app.
 */
export class ChainRejectionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ChainRejectionError'
  }
}

/**
 * The HTTP client turns every error body into a plain `Error(message)`, so a refusal from the chain is
 * recognised by its wording as well as by its class. Both the mock and the API start it with "Cardano rejected".
 */
export function isChainRejection(error: unknown): boolean {
  return error instanceof ChainRejectionError ||
    (error instanceof Error && /^Cardano rejected\b/.test(error.message))
}
