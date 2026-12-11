# Fresh-clone test

Run on 11 Dec 2026 by following `README.md` on a clean `git clone` (in a scratch folder, with a copy of `.env.example` as `.env`).
Everything was run inside the existing dev container, which already had Postgres and the extraction service reachable.

**Time:** about 2.5 minutes of commands from clone to the last passing test (install 26 s, Python packages 25 s). Well under 30 minutes, **but** see "Not covered".

## What broke

| # | Step | What happened | Fix |
|---|---|---|---|
| 1 | `git clone` of the repo from a different Linux user | `fatal: detected dubious ownership` | Not a repo problem. The dev container already runs `git config --global --add safe.directory` in `postCreateCommand`. A clone outside the container needs the same line. |
| 2 | `pnpm install --frozen-lockfile` | **Fails** (`ERR_PNPM_OUTDATED_LOCKFILE`): the committed lockfile has `@meshsdk/core@1.9.1` for `apps/web`, the committed `apps/web/package.json` does not. | `apps/web/package.json` is modified but **not committed**. Commit it together with the lockfile. Everything after this step used the working-tree `package.json`. |
| 3 | `pnpm --filter api build` / `pnpm --filter api test` | **Fails** with `Cannot find module './generated/prisma/client.js'` and a wall of "implicitly any" errors. `src/generated/` is not committed, and neither the README nor the dev container's `postCreateCommand` runs `prisma generate`. | Run `pnpm --filter api db:generate` once. Added to the README first-time steps. |
| 4 | README "Ports" table | Lists Postgres on 5432, but the uncommitted `docker-compose.yml` change maps it to 5433 on the host. | Decide which one is right before committing the compose change, then keep the table in step. |

## What worked as written

- `cp .env.example .env`
- `pnpm install` (after fix 2), `pnpm --filter @invoice-veil/shared build`
- `pnpm --filter api exec prisma migrate deploy` and `pnpm --filter api db:seed` (no pending migrations, seed message as expected)
- `pnpm --filter api test`: 54/54
- `pnpm --filter api dev` then `GET /health` shows `"database":"connected"`, `"chainMode":"fake"`
- The `curl -F file=@services/extraction/samples/invoice_0042.pdf ...` example returned INV-2026-0042 / PO-7781 with confidence levels
- Python venv, `pip install -r requirements-dev.txt`, `pytest -q`: 26 passed
- `pnpm --filter web dev` with `VITE_INVOICE_API=http` (on port 5180, since 5173 was taken) next to `pnpm --filter api dev`: the page and `src/main.tsx` return 200, and `/api/invoices?role=supplier` through Vite's proxy returns invoice JSON from the database. The browser itself was not driven.
- `pnpm --filter web test`, `lint`, `build` (24 tests on the committed code; 36 with the new component tests)

## Not covered

- **Dev Containers rebuild** and the Docker Compose services. This environment has no Docker CLI, so `docker compose --profile app up --build` (port 8080) was not run.
- The browser demo was not clicked through (no browser here), only the dev server and proxy were checked with `curl`.
- A second `pnpm --filter web dev` fails with "Port 5173 is already in use" if one is already running (`strictPort`). Not a bug, but worth a README line (added to the status section).
- Mesh wallet connect needs a real CIP-30 browser extension.
- Midnight and Cardano packages (`contracts/*`, `packages/proof-verifier`, `packages/cardano-registry`) were not installed or tested.
- The seed ran against the shared dev database, which is what the README tells a new person to do.

The 30-minute claim is therefore only shown for the commands above. The first dev-container build ("a few minutes" in the README) needs a timed run on a second machine.
