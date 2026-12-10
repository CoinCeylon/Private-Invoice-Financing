import { readFile } from "node:fs/promises";
import path from "node:path";
import { acceptanceCheck } from "../dist/acceptance.js";
import { validateRun, lifecycleDatum } from "../dist/lifecycle.js";
import { recoveryPlanHash } from "../dist/recovery.js";
import { verifyConfirmedRecoveryEvidence } from "../dist/liveVerification.js";

export async function runAcceptance(context, root) {
  try {
    if (process.env.CARDANO_LIVE_TEST !== "false" || !process.env.CARDANO_ACCEPTANCE_CONFIG)
      throw new Error("Explicit read-only configuration required.");
    const read = async file => JSON.parse(await readFile(path.resolve(root, file), "utf8"));
    const config = await read(process.env.CARDANO_ACCEPTANCE_CONFIG);
    if (config.version !== 1 || config.lifecycle?.length !== 4) throw new Error("Invalid configuration.");
    const scenarios = [];
    const kinds = { register: "registered", amend: "amended", pledge: "pledged", default: "defaulted", close: "closed", cancel: "cancelled" };
    for (const item of config.lifecycle) {
      const run = await read(item.manifest);
      validateRun(run, context.script, context.checksum, context.providerName);
      const events = [];
      for (const op of item.operations) {
        const plan = run.operations[op], verified = run.verification[op];
        if (!plan || plan.status !== "confirmed" || !verified || plan.slot !== verified.slot) throw new Error("Unconfirmed operation.");
        events.push({ kind: kinds[op], txId: plan.tx.txId, slot: plan.slot,
          entry: { ...lifecycleDatum(run, op), utxoRef: verified.utxoRef } });
      }
      if (events.length !== Object.keys(run.operations).length) throw new Error("Omitted operation.");
      scenarios.push({ name: item.name, events, excludedTransactions: item.excludedTransactions ?? [] });
    }
    const smoke = await read(config.legacy.manifest), plan = await read(config.legacy.recoveryPlan),
      journal = await read(config.legacy.recoveryJournal);
    if (plan.planHash !== recoveryPlanHash(plan) || plan.validatorHash !== context.script.policyId ||
      plan.blueprintSha256 !== context.checksum || plan.network !== "preprod" ||
      !verifyConfirmedRecoveryEvidence(plan, journal, { invoiceKey: smoke.invoiceKey,
        pledgeTxId: smoke.pledgeTxId, availableUtxoRef: smoke.availableUtxoRef }).valid)
      throw new Error("Recovery evidence invalid.");
    const datum = { invoiceKey: smoke.invoiceKey, commitment: smoke.commitment, buyer: smoke.signers.buyer,
      supplier: smoke.signers.supplier, lender: null, state: "Available", version: 0 };
    scenarios.push({ name: "Phase 6C", excludedTransactions: [smoke.pledgeTxId], events: [
      { kind: "registered", txId: smoke.registrationTxId, slot: config.legacy.registrationSlot,
        entry: { ...datum, utxoRef: smoke.availableUtxoRef } },
      { kind: "pledged", txId: plan.replacementTxId, slot: config.legacy.pledgeSlot,
        entry: { ...datum, state: "Pledged", lender: smoke.signers.lender, utxoRef: journal.pledgedUtxoRef } },
    ] });
    const result = await acceptanceCheck(context, scenarios);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "passed") process.exitCode = 1;
  } catch {
    console.log(JSON.stringify({ status: "incomplete", network: "preprod", signedTransactionCount: 0,
      submittedTransactionCount: 0, failures: ["Missing, inconsistent or unreadable acceptance evidence/configuration."] }));
    process.exitCode = 1;
  }
}
