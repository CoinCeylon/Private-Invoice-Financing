# Team notes

Notes for teammates and coding agents working on invoice-veil. Judges and visitors can start with the
[README](README.md) and the [project document](docs/PROJECT.md) instead.

- Current state of every area, owners and blockers: [`PROGRESS.md`](PROGRESS.md) (read it first).
- The plan: [`TASKS.md`](TASKS.md).
- Code conventions, git rules and domain rules: [`CLAUDE.md`](CLAUDE.md).
- Frozen module interfaces: [`docs/interfaces.md`](docs/interfaces.md).

## Frontend and research notes (P5)

These notes were written for branch `p5-frontend` on 11 Dec 2026. `PROGRESS.md` is newer where the two disagree.

**Done**
- All Must screens on `apps/web/src/lib/mock-api.ts`: upload and extraction review, buyer approval, proof panel, sealed quotes, offer comparison with net cash, document disclosure, pledge signing, payment instructions, slip upload, lender confirmation, balance, close.
- Invoice workflows use the authenticated API (`http-api.ts`).
- Wallet button connects a CIP-30 wallet through Mesh `BrowserWallet` (read only: address and tADA balance).
- Proof progress and chain entries come only from `InvoiceVeilApi` data. Mock USD minimum is 100,000 minor units (`MIN1K_USD_V1`).
- Component tests for supplier, lender and buyer workflows (`*.test.tsx` next to each feature, helper in `apps/web/src/test/dom.ts`). Web: 36 tests; lint and build pass.
- Fresh-clone run of the README (task closed; Docker timing waived): notes in `research/fresh-clone-notes.md`.

**Not done**
- **Interviews: task closed by the user with one simulated supplier interview; no real interview has been held.** Do not cite it as evidence or user research. Guide and template for real ones: `research/interview-guide.md`, `research/interviews/`.
- Wallet connect not tried with a real Eternl or Lace extension on preprod.
- Browser click-through of the sealed-offer, disclosure and rejection screens is still to do.
- The pledge is signed by the lender only (`sign-pledge`); the supplier's selection stands in for their consent. Changing that touches a frozen interface and needs P1's OK.

**Known problems (as of 11 Dec; check before relying on them)**
- `apps/web/package.json` (Mesh dependency) was not committed although the lockfile expects it, so `pnpm install --frozen-lockfile` failed on a fresh clone.
- `docker-compose.yml` had an uncommitted change that maps Postgres to host port 5433; the README Ports table says 5432.
- The API does not build until `pnpm --filter api db:generate` has run (`src/generated/` is not committed).
- `vite.config.ts` uses `strictPort`, so a second `pnpm --filter web dev` fails with "Port 5173 is already in use". Stop the first one.

## Rules that matter when editing

- Follow `CLAUDE.md`. Never change `docs/interfaces.md` or the types in `packages/shared/src` without the team's OK. The web app talks to the backend only through `InvoiceVeilApi` in `apps/web/src/lib/api.ts`.
- Money is integer minor units; rates are basis points. Fictional data only.
- Coding agents never commit, push or open PRs; changes stay uncommitted for review.
- Component tests: use `withDom` and `fakeActions` from `apps/web/src/test/dom.ts`; Radix dialogs hang happy-dom, so mock `confirm-dialog` as the existing tests do.
- Branches are `p<N>/<topic>`; commit messages are short, imperative and capitalised.
