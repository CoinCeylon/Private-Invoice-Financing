# Midnight wallet rollout and registration

The public Preview indexer does not publish an attested database deployment identity. Its event IDs can change after
an indexer rebuild. The API saves checkpoints there, but deliberately starts from the seed instead of restoring those
cursors. `MIDNIGHT_INDEXER_DEPLOYMENT_ID` plus `MIDNIGHT_INDEXER_OWNED=true` is only for an indexer whose database
deployment identity you control and verify. Changing a local label without verifying the provider does not make a
checkpoint compatible.

The wallet SDK snapshot contains balances, coins and sync positions, not the recovery seed. It is still private data.
The Compose API writes wallet files under a node-owned directory (0700) with files mode 0600. The contract's
`inMemoryPrivateStateProvider` is separate from the wallet checkpoint; this minimum-value contract has no contract
private state (`undefined`). Do not use this wallet checkpoint as a backup for another contract's private state.

Run one API replica per wallet and state volume. The in-process session map and checkpoint writer do not coordinate
across containers. Do not scale `api` above one without an interprocess wallet ownership lock or a separate wallet
service. A pending registration marker also requires manual review after an unclean shutdown.

For the hosted Preview setup, use `CHAIN_MODE=real`, `MIDNIGHT_NETWORK=preview`, the already deployed current
`MIDNIGHT_CONTRACT_ADDRESS`, and the test wallet's `MIDNIGHT_WALLET_SEED` in the private `.env`. Leave
`MIDNIGHT_INDEXER_URL` and `MIDNIGHT_NODE_URL` empty to use the Preview presets. Keep
`MIDNIGHT_INDEXER_OWNED=false` and `MIDNIGHT_INDEXER_DEPLOYMENT_ID` empty. Compose sets
`MIDNIGHT_WALLET_STATE_DIR=/var/lib/invoice-veil/midnight-wallet` and routes the local proof server. Do not put the
seed or any access token in the checkpoint directory or logs.

## Controlled rollout (requires approval before container recreation)

From the repository root in PowerShell, after reviewing the current sync and choosing a maintenance window:

```powershell
docker compose --profile app build api web
docker compose --profile app up -d --no-deps --force-recreate api web
docker compose --profile app ps
docker compose --profile app exec api sh -lc 'id; stat -c "%a %U:%G" /var/lib/invoice-veil/midnight-wallet; find /var/lib/invoice-veil/midnight-wallet -maxdepth 1 -type f -printf "%m %u:%g %f\n"'
docker compose --profile app logs --timestamps --tail=100 api
Invoke-RestMethod http://127.0.0.1:8080/api/health/networks
docker stats --no-stream private-invoice-financing-api-1
```

Do not use `docker compose down -v`; the command above leaves Postgres and the named wallet volume intact. During
the initial sync, poll `/api/health/networks` for shielded, unshielded and DUST positions and `checkpointSavedAt`.
`midnightProviders` reports endpoint reachability; `midnightWallet.proofReady` requires wallet sync, funds, contract
binding and reachable providers. Check logs for a completed sync and inspect the checkpoint file's mode, never its
contents.

After the first sync is complete, a controlled restart and timing comparison can be performed with approval:

```powershell
docker compose --profile app logs --timestamps --tail=50 api
docker stats --no-stream private-invoice-financing-api-1
docker compose --profile app restart api
docker compose --profile app logs --timestamps --tail=100 api
Invoke-RestMethod http://127.0.0.1:8080/api/health/networks
docker stats --no-stream private-invoice-financing-api-1
```

Record the time from process start to `midnightWallet.synced` and `proofReady`, plus RSS before and after. Repeat a
safe read-only `verify` request several times for request latency; a new proof submits a transaction and needs separate
approval. On the public Preview indexer, `checkpointRestored` must remain false, so a restored-startup benchmark is
not available. Run that comparison only against an indexer whose deployment identity is verifiable.

## NIGHT registration (no transaction submitted during this phase)

After the faucet's 5,000 tNIGHT request has landed and the wallet reports `synced: true`, sign in as an active admin.
Use the authenticated browser session to request the read-only plan:

```javascript
const plan = await fetch('/api/management/midnight/registration-plan').then(r => r.json());
console.table(plan);
```

Check `network: "preview"`, `nightStar`, `registeredUtxos`, `unregisteredUtxos`, the hashed
`unregisteredUtxoIds`, and `estimatedFeeSpeck`. A null
`planId` means no registration is eligible or another attempt needs review. The plan uses SDK 2.0.1's
`estimateRegistration()` and does not sign. The following call is **the separate approval and transaction action**;
run it only after explicit authorization to register the displayed UTxOs and pay the estimated DUST fee:

```javascript
await fetch('/api/management/midnight/registration', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ planId: plan.planId, confirmation: 'REGISTER_NIGHT_ON_PREVIEW' }),
}).then(r => r.json());
```

The plan expires after five minutes and is invalid if the NIGHT UTxOs change. The API signs only after that check,
submits once, then waits for the synced wallet to observe registered NIGHT and available DUST. Poll
`/api/health/networks` for `registrationPhase` and `registrationTxId`. If submission fails ambiguously or the process
stops, the durable `.registration-pending` marker blocks another registration. Verify the transaction and wallet
state using the Preview explorer or indexer before clearing that marker manually. Never retry submission blindly.
