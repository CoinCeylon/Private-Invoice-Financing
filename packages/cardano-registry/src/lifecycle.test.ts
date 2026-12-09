import assert from "node:assert/strict";
import { RegistryError } from "@invoice-veil/shared";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, cst } from "@meshsdk/core";
import type { IFetcher, UTxO } from "@meshsdk/core";
import { createDemoSigner } from "./index.js";
import { createRegistry } from "./registry.js";
import { loadBlueprint } from "./blueprint.js";
import { encodeDatum } from "./encoding.js";
import { decodeCstOutput } from "./ledgerDiagnostics.js";
import type { RegistryProvider } from "./provider.js";
import { newLifecycle, planLifecycle, executeLifecycle, verifyLifecycle, authorizeLifecycle,
  validateRun, PROTECTED_INVOICE, lifecycleDatum, atomicLifecycleWrite, withLifecycleLock,
  lifecycleFile, validateLifecycleTx, competingPledge, verifyCompetingPledge, lifecycleInputs, securityCheck } from "./lifecycle.js";

const script = loadBlueprint();
async function fixture() {
  // Public BIP-39 test vectors only. No local wallet files or live providers.
  const signers = await Promise.all([
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    "legal winner thank year wave sausage worth useful legal winner thank yellow",
    "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
  ].map(words => createDemoSigner(words)));
  const run = newLifecycle(script, "checksum", "demeter", {
    buyer: signers[0].keyHash, supplier: signers[1].keyHash, lender: signers[2].keyHash });
  let fundsIndex = 0;
  const funds: UTxO[] = signers.flatMap(signer => [30000000, 5000000, 30000000, 5000000].map(quantity => {
    const index = fundsIndex++;
    return { input: { txHash: String(index + 1).padStart(64, "0"), outputIndex: 0 },
      output: { address: signer.address, amount: [{ unit: "lovelace", quantity: String(quantity) }] } };
  }));
  let source: UTxO | undefined;
  const history: UTxO[] = [];
  let stale = false, posts = 0;
  const provider: RegistryProvider = {
    evaluatorName: "ogmios",
    fetchAddressUTxOs: async address => stale ? [] : [...funds, ...(source ? [source] : [])].filter(row => row.output.address === address),
    fetchUTxOs: async (hash, index) => [...funds, ...history, ...(source ? [source] : [])].filter(row => row.input.txHash === hash && row.input.outputIndex === index),
    parameters: async () => ({ protocol: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST] }),
    evaluate: async (cbor, inputs) => {
      try { return await new cst.OfflineEvaluatorScalus({ fetchUTxOs: async () => [] } as unknown as IFetcher, "preprod").evaluateTx(cbor, inputs); }
      catch (error) {
        if (error && typeof error === "object" && "message" in error && String(error.message).startsWith("Error evaluated"))
          throw new RegistryError("script-rejected", "Offline Scalus rejected the validator transition.");
        throw error;
      }
    },
    fetchTransaction: async () => null,
    submitTx: async () => { posts++; throw new Error("ambiguous transport outcome"); },
  };
  const context = { script, checksum: "checksum", providerName: "demeter", provider, registry: createRegistry(script, provider) };
  const events: Awaited<ReturnType<typeof context.registry.listEvents>> = [];
  return { run, context, signers, funds, posts: () => posts, stale: () => { stale = true; },
    confirm: (operation: "register" | "amend" | "pledge" | "default" | "close" | "cancel") => {
      const plan = run.operations[operation]!;
      const outputs = cst.deserializeTx(plan.tx.cbor).body().outputs().map((output, outputIndex) => {
        const decoded = decodeCstOutput(output, DEFAULT_PROTOCOL_PARAMETERS.coinsPerUtxoSize);
        return { input: { txHash: plan.tx.txId, outputIndex }, output: { address: decoded.address,
          amount: decoded.assets.map(({ unit, quantity }) => ({ unit, quantity })), plutusData: decoded.inlineDatum },
          collateral: false, reference: false };
      });
      const inputs = [...funds, ...(source ? [source] : [])].map(row => ({ ...row, collateral: false, reference: false }));
      if (source) history.push(source);
      source = outputs.find(row => row.output.address === script.address)!;
      const slot = ["register", "amend", "pledge", "default", "close", "cancel"].indexOf(operation) * 10 + 10;
      provider.fetchTransaction = async hash => hash === plan.tx.txId ? ({ txHash: plan.tx.txId, slot, validContract: true,
        txIndex: 0, blockHeight: slot, blockTime: slot, blockHash: "99".repeat(32) }) : null;
      provider.fetchTransactionIO = async () => ({ hash: plan.tx.txId, inputs, outputs });
      provider.fetchTransactionCbor = async () => plan.tx.cbor;
      events.push({ kind: ({ register: "registered", amend: "amended", pledge: "pledged", default: "defaulted", close: "closed", cancel: "cancelled" } as const)[operation], invoiceKey: run.invoiceKey,
        txId: plan.tx.txId, slot, blockTime: new Date(slot * 1000).toISOString(),
        entry: { ...lifecycleDatum(run, operation), utxoRef: plan.tx.txId + "#0" } });
      context.registry.listEvents = async (after = -1) => events.filter(event => event.slot > after);
    },
    registered: () => {
      const ref = run.operations.register!.tx.txId;
      source = { input: { txHash: ref, outputIndex: 0 }, output: { address: script.address,
        amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: script.policyId + run.invoiceKey, quantity: "1" }],
        plutusData: encodeDatum(lifecycleDatum(run, "register")) } };
      run.operations.register!.status = "confirmed";
      run.verification.register = { slot: 1, utxoRef: ref + "#0", events: ["registered"] };
    } };
}

test("lifecycle registration and Available amendment plans evaluate without submitting", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register");
  f.registered();
  await planLifecycle(f.context, f.run, "amend");
  assert.deepEqual(f.run.operations.amend!.tx.requiredSigners, [f.run.signers.buyer, f.run.signers.supplier]);
  assert.equal((await verifyLifecycle(f.context, f.run, "amend")).confirmed, false);
  assert.equal(f.posts(), 0);
});

test("pledge and default extend confirmed amended run with frozen version semantics", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register"); f.confirm("register");
  await verifyLifecycle(f.context, f.run, "register");
  await planLifecycle(f.context, f.run, "amend"); f.confirm("amend");
  await verifyLifecycle(f.context, f.run, "amend");
  const amendedCommitment = f.run.updatedCommitment;
  await planLifecycle(f.context, f.run, "pledge");
  assert.deepEqual(f.run.operations.pledge!.tx.requiredSigners, [f.run.signers.supplier, f.run.signers.lender]);
  const pledgeDatum = cst.deserializeTx(f.run.operations.pledge!.tx.cbor).body().outputs().find(o => o.toCore().address === script.address)!;
  assert.equal(pledgeDatum.datum()!.asInlineData()!.toCbor().toString(), encodeDatum({ ...lifecycleDatum(f.run, "pledge") }));
  assert.equal(lifecycleDatum(f.run, "pledge").version, 1, "pledge preserves version");
  assert.equal(lifecycleDatum(f.run, "pledge").commitment, amendedCommitment);
  f.confirm("pledge"); await verifyLifecycle(f.context, f.run, "pledge");
  await planLifecycle(f.context, f.run, "default");
  assert.deepEqual(f.run.operations.default!.tx.requiredSigners, [f.run.signers.lender]);
  assert.equal(lifecycleDatum(f.run, "default").version, 1, "default preserves version");
  assert.equal(lifecycleDatum(f.run, "default").state, "Defaulted");
});

test("confirmed lifecycle checks provider IO, successor and exclusive historical cursor", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register");
  f.confirm("register");
  assert.equal((await verifyLifecycle(f.context, f.run, "register")).confirmed, true);
  await planLifecycle(f.context, f.run, "amend");
  f.confirm("amend");
  assert.equal((await verifyLifecycle(f.context, f.run, "amend")).confirmed, true);
  assert.deepEqual(f.run.verification.amend!.events, ["registered", "amended"]);
  assert.equal(f.run.expected.version, 1);
  f.context.registry.listEvents = async () => [];
  await assert.rejects(verifyLifecycle(f.context, f.run, "amend"), /history/);
  assert.equal(f.posts(), 0);
});

test("lifecycle refuses outputs below the current minimum ADA", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register");
  const parameters = await f.context.provider.parameters();
  assert.throws(() => validateLifecycleTx(f.run, f.run.operations.register!, script, f.funds,
    { ...parameters, protocol: { ...parameters.protocol, coinsPerUtxoSize: 1000000 } }), /minimum ADA/);
});

test("lifecycle approvals bind operation, exact body, plan and explicit live opt-in", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register");
  const p = f.run.operations.register!;
  for (const args of [["false", true, p.tx.txId, p.planHash], ["true", false, p.tx.txId, p.planHash],
    ["true", true, "00".repeat(32), p.planHash], ["true", true, p.tx.txId, "00".repeat(32)]] as const)
    assert.throws(() => authorizeLifecycle(f.run, "register", args[0], args[1], args[2], args[3]));
  assert.throws(() => authorizeLifecycle(f.run, "amend", "true", true, p.tx.txId, p.planHash));
  f.run.updatedCommitment = "00".repeat(32);
  assert.throws(() => authorizeLifecycle(f.run, "register", "true", true, p.tx.txId, p.planHash));
});

test("stale lifecycle inputs fail before signing", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register");
  const p = f.run.operations.register!;
  f.stale();
  await assert.rejects(executeLifecycle(f.context, f.run, "register", { live: "true", execute: true, txId: p.tx.txId, hash: p.planHash },
    async () => { assert.fail("must not sign"); }, async () => {}), /stale/);
  assert.equal(f.posts(), 0);
});

test("durable intent precedes one POST; ambiguous reconciliation never retries", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register");
  const p = f.run.operations.register!, writes: string[] = [];
  const approval = { live: "true", execute: true, txId: p.tx.txId, hash: p.planHash };
  await executeLifecycle(f.context, f.run, "register", approval, async () => f.signers, async () => {
    if (p.status === "intent") assert.equal(f.posts(), 0);
    writes.push(p.status);
  });
  assert.deepEqual(writes, ["intent", "ambiguous"]);
  await verifyLifecycle(f.context, f.run, "register");
  await assert.rejects(executeLifecycle(f.context, f.run, "register", approval, async () => f.signers, async () => {}));
  await assert.rejects(planLifecycle(f.context, f.run, "register"));
  assert.equal(f.posts(), 1);
});

test("protected Phase 6C invoice is refused", async () => {
  const f = await fixture(); f.run.invoiceKey = PROTECTED_INVOICE;
  assert.throws(() => validateRun(f.run, script, "checksum", "demeter"), /protected/);
  await assert.rejects(planLifecycle(f.context, f.run, "register"));
  assert.equal(f.posts(), 0);
});

test("atomic lifecycle creation preserves existing files and concurrent lock excludes execution", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "lifecycle-test-"));
  try {
    const file = await lifecycleFile(dir);
    const f = await fixture();
    await atomicLifecycleWrite(file, f.run, true);
    const original = await readFile(file, "utf8");
    await assert.rejects(atomicLifecycleWrite(file, f.run, true), { code: "EEXIST" });
    assert.equal(await readFile(file, "utf8"), original);
    await withLifecycleLock(file, async () => {
      await assert.rejects(withLifecycleLock(file, async () => assert.fail("concurrent execution")), { code: "EEXIST" });
    });
    await assert.rejects(lifecycleFile(dir, path.join(dir, "old-smoke.json")));
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("amended Defaulted v1 closes with verified five-event history", async () => {
  const f = await fixture();
  for (const op of ["register", "amend", "pledge", "default"] as const) {
    await planLifecycle(f.context, f.run, op); f.confirm(op); await verifyLifecycle(f.context, f.run, op);
  }
  const priorHash = f.run.operations.register!.planHash;
  await planLifecycle(f.context, f.run, "close");
  assert.equal(f.run.operations.register!.planHash, priorHash);
  assert.deepEqual(f.run.operations.close!.tx.requiredSigners, [f.run.signers.lender]);
  assert.deepEqual(f.run.operations.close!.predecessor?.utxoRef, f.run.verification.default!.utxoRef);
  assert.equal(lifecycleDatum(f.run, "close").version, 1);
  assert.equal(lifecycleDatum(f.run, "close").commitment, f.run.updatedCommitment);
  f.confirm("close"); await verifyLifecycle(f.context, f.run, "close");
  assert.deepEqual(f.run.verification.close!.events, ["registered", "amended", "pledged", "defaulted", "closed"]);
  assert.equal(f.run.expected.state, "Closed"); assert.equal(f.posts(), 0);
  await assert.rejects(planLifecycle(f.context, f.run, "close"), /replanned/);
});

test("direct registration to Pledged v0 to Closed v0 has separate history", async () => {
  const f = await fixture(), another = await fixture();
  assert.notEqual(f.run.invoiceKey, another.run.invoiceKey);
  await planLifecycle(f.context, f.run, "register"); f.confirm("register"); await verifyLifecycle(f.context, f.run, "register");
  await planLifecycle(f.context, f.run, "pledge");
  assert.equal(lifecycleDatum(f.run, "pledge").version, 0);
  assert.equal(lifecycleDatum(f.run, "pledge").commitment, f.run.originalCommitment);
  f.confirm("pledge"); await verifyLifecycle(f.context, f.run, "pledge");
  await planLifecycle(f.context, f.run, "close");
  assert.equal(lifecycleDatum(f.run, "close").version, 0);
  assert.equal(lifecycleDatum(f.run, "close").commitment, f.run.originalCommitment);
  f.confirm("close"); await verifyLifecycle(f.context, f.run, "close");
  assert.deepEqual(f.run.verification.close!.events, ["registered", "pledged", "closed"]);
  assert.equal(f.posts(), 0);
});

test("unresolved amendment and default cannot be bypassed", async () => {
  const a = await fixture();
  await planLifecycle(a.context, a.run, "register"); a.confirm("register"); await verifyLifecycle(a.context, a.run, "register");
  await planLifecycle(a.context, a.run, "amend");
  await assert.rejects(planLifecycle(a.context, a.run, "pledge"), /Unresolved amendment/);
  const b = await fixture();
  await planLifecycle(b.context, b.run, "register"); b.confirm("register"); await verifyLifecycle(b.context, b.run, "register");
  await planLifecycle(b.context, b.run, "pledge"); b.confirm("pledge"); await verifyLifecycle(b.context, b.run, "pledge");
  await planLifecycle(b.context, b.run, "default");
  await assert.rejects(planLifecycle(b.context, b.run, "close"), /Unresolved default/);
  assert.equal(a.posts() + b.posts(), 0);
});


test("fresh Available v0 cancels to terminal v0 with authenticated history", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register"); f.confirm("register"); await verifyLifecycle(f.context, f.run, "register");
  const oldHash = f.run.operations.register!.planHash;
  await planLifecycle(f.context, f.run, "cancel");
  assert.deepEqual(f.run.operations.cancel!.tx.requiredSigners, [f.run.signers.buyer, f.run.signers.supplier]);
  assert.equal(f.run.operations.cancel!.predecessor?.utxoRef, f.run.verification.register!.utxoRef);
  assert.equal(lifecycleDatum(f.run, "cancel").version, 0);
  assert.equal(lifecycleDatum(f.run, "cancel").commitment, f.run.originalCommitment);
  assert.equal(lifecycleDatum(f.run, "cancel").lender, null);
  assert.equal(f.run.operations.register!.planHash, oldHash);
  f.confirm("cancel"); await verifyLifecycle(f.context, f.run, "cancel");
  assert.deepEqual(f.run.verification.cancel!.events, ["registered", "cancelled"]);
  assert.equal(f.run.expected.state, "Cancelled");
  assert.equal(f.posts(), 0);
  await assert.rejects(planLifecycle(f.context, f.run, "cancel"), /replanned/);
});

test("amended Available v1 cancellation preserves the approved commitment and version", async () => {
  const f = await fixture();
  for (const operation of ["register", "amend"] as const) {
    await planLifecycle(f.context, f.run, operation); f.confirm(operation); await verifyLifecycle(f.context, f.run, operation);
  }
  await planLifecycle(f.context, f.run, "cancel");
  assert.equal(f.run.operations.cancel!.predecessor?.utxoRef, f.run.verification.amend!.utxoRef);
  assert.equal(lifecycleDatum(f.run, "cancel").version, 1);
  assert.equal(lifecycleDatum(f.run, "cancel").commitment, f.run.updatedCommitment);
  f.confirm("cancel"); await verifyLifecycle(f.context, f.run, "cancel");
  assert.deepEqual(f.run.verification.cancel!.events, ["registered", "amended", "cancelled"]);
  assert.equal(f.posts(), 0);
});

test("unresolved amendment or pledge and stale predecessor block cancellation", async () => {
  const a = await fixture();
  await planLifecycle(a.context, a.run, "register"); a.confirm("register"); await verifyLifecycle(a.context, a.run, "register");
  await planLifecycle(a.context, a.run, "amend");
  await assert.rejects(planLifecycle(a.context, a.run, "cancel"), /Unresolved amendment/);
  const b = await fixture();
  await planLifecycle(b.context, b.run, "register"); b.confirm("register"); await verifyLifecycle(b.context, b.run, "register");
  await planLifecycle(b.context, b.run, "pledge");
  await assert.rejects(planLifecycle(b.context, b.run, "cancel"), /blocks cancellation/);
  assert.equal(a.posts() + b.posts(), 0);
});

test("two independently evaluated pledge candidates share one Available input; either winner makes the other stale", async () => {
  for (const reverse of [false, true]) {
    const f = await fixture();
    await planLifecycle(f.context, f.run, "register"); f.confirm("register"); await verifyLifecycle(f.context, f.run, "register");
    await planLifecycle(f.context, f.run, "pledge");
    const contest = await competingPledge(f.context, f.run, f.run.signers.buyer);
    assert.notEqual(contest.winner.txId, contest.competitor.txId);
    assert.notEqual(contest.winner.lender, contest.competitor.lender);
    assert.equal(contest.predecessor, f.run.verification.register!.utxoRef);
    assert.equal(contest.evaluation.tag, "SPEND");
    assert.equal(f.posts(), 0);
    if (!reverse) {
      f.confirm("pledge"); await verifyLifecycle(f.context, f.run, "pledge");
      await assert.rejects(lifecycleInputs(f.context.provider, {
        cbor: contest.competitor.cbor, txId: contest.competitor.txId,
        requiredSigners: contest.competitor.requiredSigners }), /stale or inconsistent/);
      const verified = await verifyCompetingPledge(f.context, f.run, contest);
      assert.deepEqual(verified.history, ["registered", "pledged"]);
      assert.equal(verified.secondPledgeEvaluation, "script-rejected");
    } else {
      // Simulated ledger application of B; no signature or submission occurs.
      const original = f.run.operations.pledge!;
      f.run.operations.pledge = { ...original,
        tx: { cbor: contest.competitor.cbor, txId: contest.competitor.txId,
          requiredSigners: contest.competitor.requiredSigners }, planHash: contest.competitor.planHash };
      f.confirm("pledge");
      await assert.rejects(lifecycleInputs(f.context.provider, original.tx), /stale or inconsistent/);
    }
    assert.equal(f.posts(), 0);
  }
});


test("security checks compare valid controls with unrelated script-visible lender and preserve evidence", async () => {
  const f = await fixture();
  for (const op of ["register", "pledge"] as const) {
    await planLifecycle(f.context, f.run, op); f.confirm(op); await verifyLifecycle(f.context, f.run, op);
  }
  const original = JSON.stringify(f.run);
  const result = await securityCheck(f.context, f.run);
  assert.equal(result.results.length, 2);
  assert.ok(result.results.every(row => row.actual === "script-rejected" && row.contextValidated && row.unchanged));
  assert.equal(JSON.stringify(f.run), original);
  assert.equal(f.posts(), 0);
});

test("security checks fail closed on provider failure and unexpected evaluation success", async () => {
  for (const failure of [true, false]) {
    const f = await fixture();
    for (const op of ["register", "pledge"] as const) {
      await planLifecycle(f.context, f.run, op); f.confirm(op); await verifyLifecycle(f.context, f.run, op);
    }
    const evaluate = f.context.provider.evaluate;
    f.context.provider.evaluate = async (cbor, inputs) => {
      const core = cst.deserializeTx(cbor).body().toCore();
      if (core.requiredExtraSignatures?.includes(f.run.signers.buyer as never)) {
        if (failure) throw new RegistryError("provider-unavailable", "simulated rate limit");
        return [{ tag: "SPEND", index: 0, budget: { mem: 1, steps: 1 } }];
      }
      return evaluate(cbor, inputs);
    };
    await assert.rejects(securityCheck(f.context, f.run), failure ? /rate limit/ : /evaluated successfully/);
    assert.equal(f.posts(), 0);
  }
});

test("registration supplier-only script-visible authorization is rejected by Scalus", async () => {
  const f = await fixture();
  await planLifecycle(f.context, f.run, "register");
  const tx = f.run.operations.register!.tx;
  const core = cst.deserializeTx(tx.cbor).toCore();
  const candidate = cst.Transaction.fromCore({ ...core, body: { ...core.body,
    requiredExtraSignatures: [f.run.signers.supplier as never] } }).toCbor();
  const inputs = await lifecycleInputs(f.context.provider, tx);
  await assert.rejects(f.context.provider.evaluate(candidate, inputs), { code: "script-rejected" });
  assert.equal(f.posts(), 0);
});
