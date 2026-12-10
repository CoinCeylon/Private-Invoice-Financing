import { providerFromEnvironment } from "../dist/provider.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { runAcceptance } from "./acceptance.mjs";
import { createRegistry } from "../dist/registry.js";
import { newLifecycle, lifecycleFile, readLifecycle, withLifecycleLock, atomicLifecycleWrite,
  validateRun, planLifecycle, executeLifecycle, verifyLifecycle, competingPledge, verifyCompetingPledge, securityCheck } from "../dist/lifecycle.js";

export async function runLifecycle({ RUN_DIR, requirePreprod, blueprintIdentity, loadMnemonics, signersFrom }) {
  const [action, ...args] = process.argv.slice(3);
  if (action === "acceptance") {
    if (args.length !== 1 || args[0] !== "check" || process.env.CARDANO_LIVE_TEST !== "false")
      throw new Error("Use acceptance check with CARDANO_LIVE_TEST=false.");
    requirePreprod(false);
    const { script, checksum } = await blueprintIdentity();
    const provider = providerFromEnvironment(process.env);
    return runAcceptance({ script, checksum, providerName: process.env.CARDANO_PROVIDER,
      provider, registry: createRegistry(script, provider) }, path.resolve(RUN_DIR, "../.."));
  }
  const operation = action === "status" ? undefined : args.shift();
  if (!["plan", "execute", "verify", "status", "contest", "security"].includes(action) ||
      action === "security" && operation !== "check" ||
      action === "contest" && !["prepare", "check"].includes(operation) ||
      ["plan", "execute", "verify"].includes(action) && !["register", "amend", "pledge", "default", "close", "cancel"].includes(operation)) {
    throw new Error("Usage: lifecycle <plan|execute|verify> <register|amend|pledge|default|close|cancel>, lifecycle contest <prepare|check>, or lifecycle status");
  }
  const approval = { live: process.env.CARDANO_LIVE_TEST, execute: false };
  const seen = new Set();
  while (args.length) {
    const flag = args.shift();
    if (action !== "execute" || seen.has(flag)) throw new Error("Unexpected or repeated argument.");
    seen.add(flag);
    if (flag === "--execute") approval.execute = true;
    else if (["--approve-tx", "--approve-plan"].includes(flag) && /^[0-9a-f]{64}$/.test(args[0] ?? "")) {
      approval[flag === "--approve-tx" ? "txId" : "hash"] = args.shift();
    } else throw new Error("Invalid execution approval argument.");
  }
  requirePreprod(action === "execute");
  if (action === "security" && process.env.CARDANO_LIVE_TEST !== "false") throw new Error("Security checks require CARDANO_LIVE_TEST=false.");
  const { script, checksum } = await blueprintIdentity();
  const provider = providerFromEnvironment(process.env);
  const context = { script, checksum, providerName: process.env.CARDANO_PROVIDER ?? "blockfrost",
    provider, registry: createRegistry(script, provider) };
  const configured = process.env.CARDANO_LIFECYCLE_MANIFEST;
  const fresh = action === "plan" && operation === "register" && !configured;
  if (!fresh && !configured) throw new Error("Set CARDANO_LIFECYCLE_MANIFEST to this lifecycle run's absolute path.");
  const file = await lifecycleFile(RUN_DIR, configured);
  await withLifecycleLock(file, async () => {
    let run;
    if (fresh) {
      const signers = await signersFrom(await loadMnemonics());
      run = newLifecycle(script, checksum, context.providerName,
        Object.fromEntries(Object.entries(signers).map(([role, signer]) => [role, signer.keyHash])));
    } else run = await readLifecycle(file);
    validateRun(run, script, checksum, context.providerName);
    const persist = () => atomicLifecycleWrite(file, run);
    let result;
    if (action === "plan") {
      result = await planLifecycle(context, run, operation);
      await atomicLifecycleWrite(file, run, fresh);
    } else if (action === "security") {
      result = await securityCheck(context, run);
    } else if (action === "contest") {
      const artifact = file.replace(/\.json$/, "-contest.json");
      if (operation === "prepare") {
        if (run.operations.amend || run.operations.default || run.operations.close || run.operations.cancel)
          throw new Error("Contest requires a fresh registration-only lifecycle run.");
        const candidate = await competingPledge(context, run, run.signers.buyer);
        await atomicLifecycleWrite(artifact, candidate, true);
        result = { artifact, predecessor: candidate.predecessor,
          winner: candidate.winner, competitor: { txId: candidate.competitor.txId,
            planHash: candidate.competitor.planHash, lender: candidate.competitor.lender,
            requiredSigners: candidate.competitor.requiredSigners }, evaluation: candidate.evaluation,
          status: candidate.status };
      } else {
        const candidate = JSON.parse(await readFile(artifact, "utf8"));
        result = await verifyCompetingPledge(context, run, candidate);
      }
    } else if (action === "execute") {
      result = await executeLifecycle(context, run, operation, approval,
        async () => Object.values(await signersFrom(await loadMnemonics())), persist);
    } else {
      const selected = operation ?? (["cancel", "close", "default", "pledge", "amend", "register"].find(op => run.operations[op]) ?? "register");
      result = await verifyLifecycle(context, run, selected);
      if (result.confirmed) await persist();
    }
    console.log(JSON.stringify({ manifest: file, runId: run.runId, invoiceKey: run.invoiceKey,
      expected: run.expected, operations: Object.fromEntries(Object.entries(run.operations).map(([op, plan]) =>
        [op, { txId: plan.tx.txId, planHash: plan.planHash, status: plan.status, slot: plan.slot }])), result }, null, 2));
  });
}
