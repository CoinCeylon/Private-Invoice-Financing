# P5 frontend report: Must screens and rejected second financing

Date: 10 Dec 2026. Scope: the first two P5 items in `TASKS.md` Stage 1. All data is fictional.

## Must screens on `mock-api.ts`

| Screen | Where | State |
|---|---|---|
| Sealed offers | Lender: `quote-panel.tsx`; supplier: `offer-comparison.tsx` | Already done. A lender sees only their own quote. The buyer never sees offers. |
| Offer comparison with net cash | `offer-comparison.tsx`, `lib/offers.ts` | Already done. Net cash = amount minus fee (LKR 117,000 for Lender A in the README example). "Best value" tag. |
| Disclosure | `supplier/disclosure-panel.tsx` (new), `lender-workflow.tsx` | New. Supplier sees "only Lender A can open the documents", Lender B "sealed". The losing lender gets a "quote not selected" notice. |
| Pledge signing | `lender-workflow.tsx`, disclosure panel | Lender signs behind a confirm dialog. The supplier sees whether the pledge is waiting or recorded. |
| Payment instruction, slip result, lender confirmation, balance, close | `buyer-workflow.tsx`, `slip-result.tsx`, `lender-settlement.tsx`, `settlement-tracker.tsx` | Already done. |

## Rejected second financing

- The mock refuses a second pledge (same invoice number already pledged) and a second `select-offer` on a pledged invoice, with `ChainRejectionError`.
- The page shows one red `ChainRejection` panel: "Rejected by Cardano preprod", "This invoice cannot be financed twice", no transaction recorded, status unchanged. A toast is not used for this case.
- The real API answers 409 `already-financed` with a message starting "Cardano rejected", so the same panel appears with `VITE_INVOICE_API=http` (`isChainRejection` matches the wording).
- Demo path (mock): supplier selects Lender A, Lender A signs the pledge, supplier presses "Try financing with Lender B too".

## Open points

- The pledge is signed by the lender only (`sign-pledge`). The README says "Lender A and the supplier sign"; adding a supplier signature would change the frozen action list, so it needs P1's OK.
- With the real API the second-financing demo button is hidden: the API refuses only at `sign-pledge` for a re-uploaded duplicate invoice.
- Not yet clicked through in a browser; build, lint and 21 tests pass.
