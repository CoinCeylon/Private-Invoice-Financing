// Offer rules and figures. Same rules and rounding as apps/web/src/lib/offers.ts, so the amounts the API records
// (advance, balance) are the ones the lender and supplier saw on screen.
import type { QuoteTerms } from "./contract.js";

export function validQuote({ advanceBps, feeBps, recourseBps }: QuoteTerms): boolean {
  return [advanceBps, feeBps, recourseBps].every((rate) => Number.isInteger(rate) && rate >= 0 && rate <= 10_000) &&
    advanceBps > 0 && advanceBps + feeBps <= 10_000;
}

/** Basis points of an amount, rounded half up to whole minor units (as the web app does). */
function applyRate(amountMinor: bigint, basisPoints: number): bigint {
  return (amountMinor * BigInt(basisPoints) + 5_000n) / 10_000n;
}

export function offerFigures(amountMinor: bigint, terms: QuoteTerms) {
  const fee = applyRate(amountMinor, terms.feeBps);
  const fullAdvance = applyRate(amountMinor, terms.advanceBps);
  const advance = fullAdvance < amountMinor - fee ? fullAdvance : amountMinor - fee;
  return { advance, fee, balance: amountMinor - advance - fee };
}
