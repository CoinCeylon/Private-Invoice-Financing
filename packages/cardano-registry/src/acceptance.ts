import type { RegistryEntry, RegistryEventKind } from "@invoice-veil/shared";
import type { LifecycleContext } from "./lifecycle.js";
import { encodeDatum } from "./encoding.js";

export interface AcceptanceScenario {
  name: string;
  events: { kind: RegistryEventKind; txId: string; slot: number; entry: RegistryEntry }[];
  excludedTransactions: string[];
}

/** One authenticated history scan, no builders, wallet access, signing or writes. */
export async function acceptanceCheck(context: LifecycleContext, scenarios: AcceptanceScenario[]) {
  const report = { status: "incomplete", network: "preprod", validatorHash: context.script.policyId,
    blueprintSha256: context.checksum, scenarios: [] as object[], confirmedTransactionCount: 0,
    positiveOperationCoverage: [] as string[], failures: [] as string[],
    negativeEvidence: { provenance: "developer-supplied Phase 6C/7.5/7.6 logs; not re-evaluated",
      offline: "Aiken authorization/state matrix; Scalus controls; simulated competing-input tests",
      live: ["sequential double pledge", "stale competitor", "unrelated-lender Default", "unrelated-lender Close"] },
    limitations: ["Local file locks are not distributed reservations", "One UTxO does not prove global invoice uniqueness",
      "P2 needs durable idempotency, complete slot groups and rollback-aware reconciliation"],
    signedTransactionCount: 0, submittedTransactionCount: 0 };
  try {
    if (scenarios.length !== 5 || scenarios.reduce((n, s) => n + s.events.length, 0) !== 14 ||
      new Set(scenarios.map(s => s.events.at(-1)?.entry.invoiceKey)).size !== 5)
      throw new Error("Expected five distinct scenarios and fourteen events.");
    const history = await context.registry.listEvents();
    const coverage = new Set<string>();
    for (const scenario of scenarios) {
      const expected = scenario.events.at(-1)!.entry;
      const actual = await context.registry.getEntry(expected.invoiceKey);
      const events = history.filter(event => event.invoiceKey === expected.invoiceKey);
      let valid = !!actual && actual.utxoRef === expected.utxoRef && encodeDatum(actual) === encodeDatum(expected) &&
        events.length === scenario.events.length;
      for (let index = 0; index < scenario.events.length; index++) {
        const wanted = scenario.events[index], event = events[index];
        const tx = await context.provider.fetchTransaction?.(wanted.txId);
        const matches = !!tx?.validContract && tx.txHash === wanted.txId && tx.slot === wanted.slot &&
          !!event && event.txId === wanted.txId && event.kind === wanted.kind && event.slot === wanted.slot &&
          event.entry.utxoRef === wanted.entry.utxoRef && encodeDatum(event.entry) === encodeDatum(wanted.entry) &&
          (index === 0 || event.slot >= events[index - 1].slot);
        valid &&= matches;
        if (matches) { report.confirmedTransactionCount++; coverage.add(wanted.kind); }
      }
      valid &&= !events.some(event => scenario.excludedTransactions.includes(event.txId));
      report.scenarios.push({ name: scenario.name, status: valid ? "passed" : "failed", expected, actual,
        expectedEventCount: scenario.events.length, actualEventCount: events.length });
      if (!valid) report.failures.push(`${scenario.name}: state, confirmation or history mismatch`);
    }
    report.positiveOperationCoverage = [...coverage];
    if (coverage.size !== 6 || report.confirmedTransactionCount !== 14)
      report.failures.push("Acceptance requires fourteen confirmations covering all six operation kinds.");
    report.status = report.failures.length ? "failed" : "passed";
  } catch {
    // Provider bodies and configuration may contain sensitive data; never echo them.
    report.failures.push("Acceptance incomplete: provider data unavailable or evidence configuration invalid.");
    report.status = "incomplete";
  }
  return report;
}
