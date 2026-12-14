import { ProofError, invoiceKey, sha256Hex, type CommitmentFieldsV1, type MinimumValueProver } from "@invoice-veil/shared";
import { FakeProver } from "@invoice-veil/shared/fakes";
import { describe, expect, it } from "vitest";
import { createMemoryBackend } from "./memory-backend.js";
import { computeCommitmentHex, hexToBytes, toCircuitFields } from "./commitment.js";
import { midnightConfigFromEnv } from "./config.js";
import { toProofError } from "./errors.js";
import { createMinimumValueProver, createProverOnBackend } from "./prover.js";

// Fictional demo invoice: Gampaha Packaging -> Market Buyer, LKR 120,000.
async function demoInvoice(): Promise<{ fields: CommitmentFieldsV1; salt: string }> {
  return {
    fields: {
      invoiceKey: await invoiceKey("market-buyer", "INV-2026-0042"),
      amountMinor: 12_000_000n,
      currency: "LKR",
      dueDate: "2027-01-15",
      documentHash: await sha256Hex("invoice file bytes"),
    },
    salt: await sha256Hex("demo salt"),
  };
}

async function expectProofError(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(ProofError);
  expect((error as ProofError).code).toBe(code);
}

describe("Midnight error classification", () => {
  it("reports a deployed verifier mismatch as a contract configuration failure", () => {
    const error = toProofError(new Error(
      "The contract is not the expected contract type. Deployed verifier key differs from the local one: proveMinimum.",
    ), "proving");
    expect(error.code).toBe("submit-failed");
    expect(error.message).toMatch(/deployed Midnight contract does not match/i);
  });
});

describe("proof retry", () => {
  it("keeps the same backend after a recoverable proof failure", async () => {
    let calls = 0;
    const backend = {
      contractAddress: "contract",
      proveMinimum: async () => {
        calls++;
        if (calls === 1) throw new ProofError("proof-server-unavailable", "Temporary outage.");
        return { txId: "ab".repeat(32) };
      },
      readProven: async () => 1n,
      close: async () => undefined,
    };
    const prover = createProverOnBackend(backend);
    const { fields, salt } = await demoInvoice();
    const commitment = await prover.computeCommitment(fields, salt);
    await expectProofError(prover.prove(commitment, fields, salt, "MIN5K_LKR_V1"), "proof-server-unavailable");
    expect((await prover.prove(commitment, fields, salt, "MIN5K_LKR_V1")).txId).toBe("ab".repeat(32));
    expect(calls).toBe(2);
  });
});

// The scenario FakeProver passes (docs/interfaces.md § 8 step 2), run on both.
const provers: [string, () => MinimumValueProver][] = [
  ["FakeProver", () => new FakeProver()],
  ["proof-verifier (memory backend, real circuit)", () => createMinimumValueProver({ backend: "memory" })],
];

describe.each(provers)("%s", (_name, make) => {
  it("proves LKR 120,000 against MIN5K_LKR_V1, reporting local then chain, and verifies", async () => {
    const prover = make();
    const { fields, salt } = await demoInvoice();
    const commitment = await prover.computeCommitment(fields, salt);
    const stages: string[] = [];
    const receipt = await prover.prove(commitment, fields, salt, "MIN5K_LKR_V1", (stage) => stages.push(stage));
    expect(stages).toEqual(["local", "chain"]);
    expect(receipt).toMatchObject({ commitment, thresholdId: "MIN5K_LKR_V1" });
    expect(receipt.txId).toMatch(/^[0-9a-f]{64}$/);
    const check = await prover.verify(commitment, "MIN5K_LKR_V1");
    expect(check).toEqual({ verified: true, thresholdId: "MIN5K_LKR_V1", txId: receipt.txId });
    expect((await prover.verify(commitment, "MIN1K_USD_V1")).verified).toBe(false);
  });

  it("refuses LKR 4,999.99 with below-threshold and records nothing", async () => {
    const prover = make();
    const { fields, salt } = await demoInvoice();
    const low = { ...fields, amountMinor: 499_999n };
    const commitment = await prover.computeCommitment(low, salt);
    await expectProofError(prover.prove(commitment, low, salt, "MIN5K_LKR_V1"), "below-threshold");
    expect(await prover.verify(commitment, "MIN5K_LKR_V1")).toEqual({
      verified: false,
      thresholdId: "MIN5K_LKR_V1",
      txId: null,
    });
  });

  const alterations: [string, (f: CommitmentFieldsV1) => CommitmentFieldsV1][] = [
    ["amount", (f) => ({ ...f, amountMinor: 15_000_000n })],
    ["currency", (f) => ({ ...f, currency: "USD" })],
    ["due date", (f) => ({ ...f, dueDate: "2027-01-16" })],
    ["invoice key", (f) => ({ ...f, invoiceKey: "ab".repeat(32) })],
    ["document hash", (f) => ({ ...f, documentHash: "cd".repeat(32) })],
  ];

  it.each(alterations)("refuses an altered %s with commitment-mismatch", async (_field, alter) => {
    const prover = make();
    const { fields, salt } = await demoInvoice();
    const commitment = await prover.computeCommitment(fields, salt);
    await expectProofError(prover.prove(commitment, alter(fields), salt, "MIN5K_LKR_V1"), "commitment-mismatch");
  });

  it("refuses a different salt with commitment-mismatch", async () => {
    const prover = make();
    const { fields, salt } = await demoInvoice();
    const commitment = await prover.computeCommitment(fields, salt);
    await expectProofError(prover.prove(commitment, fields, "ef".repeat(32), "MIN5K_LKR_V1"), "commitment-mismatch");
  });

  it("refuses an LKR invoice against MIN1K_USD_V1 with wrong-currency", async () => {
    const prover = make();
    const { fields, salt } = await demoInvoice();
    const commitment = await prover.computeCommitment(fields, salt);
    await expectProofError(prover.prove(commitment, fields, salt, "MIN1K_USD_V1"), "wrong-currency");
  });

  it("proves USD 2,500 against MIN1K_USD_V1", async () => {
    const prover = make();
    const { fields, salt } = await demoInvoice();
    const usd = { ...fields, amountMinor: 250_000n, currency: "USD" as const };
    const commitment = await prover.computeCommitment(usd, salt);
    await prover.prove(commitment, usd, salt, "MIN1K_USD_V1");
    expect((await prover.verify(commitment, "MIN1K_USD_V1")).verified).toBe(true);
  });
});

describe("computeCommitment", () => {
  it("is 32 bytes of lower-case hex and changes with every field", async () => {
    const { fields, salt } = await demoInvoice();
    const base = computeCommitmentHex(fields, salt);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    const variants = [
      { ...fields, amountMinor: 12_000_001n },
      { ...fields, currency: "USD" as const },
      { ...fields, dueDate: "2027-01-16" },
      { ...fields, invoiceKey: "ab".repeat(32) },
      { ...fields, documentHash: "cd".repeat(32) },
    ].map((f) => computeCommitmentHex(f, salt));
    variants.push(computeCommitmentHex(fields, "ef".repeat(32)));
    expect(new Set([base, ...variants]).size).toBe(7);
  });

  it("matches a frozen value, so any change to the struct or hash is caught", async () => {
    const { fields, salt } = await demoInvoice();
    expect(computeCommitmentHex(fields, salt)).toMatchInlineSnapshot(`"e1b0042d5d9f75fd99295c82f5af7b59d24d006701cc3131f3f63f1688a47b21"`);
  });

  it("matches the hash inside the impure circuit byte for byte", async () => {
    // The circuit recomputes persistentHash(fields) itself and records the commitment only if the
    // value computed in TypeScript is identical.
    const backend = await createMemoryBackend();
    const { fields, salt } = await demoInvoice();
    const commitment = hexToBytes(computeCommitmentHex(fields, salt), "commitment");
    await backend.proveMinimum(commitment, 1n, toCircuitFields(fields, salt), () => undefined);
    expect(await backend.readProven(commitment)).toBe(1n);
  });

  it("maps the shared fields onto InvoiceCommitmentV1", async () => {
    const { fields, salt } = await demoInvoice();
    const circuit = toCircuitFields(fields, salt);
    expect(circuit.version).toBe(1n);
    expect(circuit.currency).toBe(1n);
    expect(circuit.dueDateDays).toBe(BigInt(Date.UTC(2027, 0, 15) / 86_400_000));
    expect(circuit.amountMinor).toBe(12_000_000n);
    expect(() => toCircuitFields({ ...fields, invoiceKey: "XYZ" }, salt)).toThrow(RangeError);
  });
});

describe("the circuit enforces every check even without the library's own checks", () => {
  it.each([
    ["below-threshold", { amountMinor: 499_999n }, 1n],
    ["wrong-currency", {}, 2n],
  ] as const)("%s", async (code, change, thresholdCode) => {
    const backend = await createMemoryBackend();
    const { fields, salt } = await demoInvoice();
    const altered = { ...fields, ...change };
    const commitment = hexToBytes(computeCommitmentHex(altered, salt), "commitment");
    const error = await backend
      .proveMinimum(commitment, thresholdCode, toCircuitFields(altered, salt), () => undefined)
      .then(() => undefined, (e: unknown) => toProofError(e, "proving"));
    expect(error?.code).toBe(code);
  });

  it("commitment-mismatch", async () => {
    const backend = await createMemoryBackend();
    const { fields, salt } = await demoInvoice();
    const commitment = hexToBytes(computeCommitmentHex(fields, salt), "commitment");
    const altered = toCircuitFields({ ...fields, amountMinor: 50_000_000n }, salt);
    const error = await backend
      .proveMinimum(commitment, 1n, altered, () => undefined)
      .then(() => undefined, (e: unknown) => toProofError(e, "proving"));
    expect(error?.code).toBe("commitment-mismatch");
  });
});

describe("toProofError", () => {
  it("maps an unreachable proof server", () => {
    expect(toProofError(new Error("fetch failed", { cause: new Error("connect ECONNREFUSED") }), "proving").code).toBe(
      "proof-server-unavailable",
    );
  });
  it("maps a failure after proving to submit-failed", () => {
    expect(toProofError(new Error("Transaction rejected by node"), "submitting").code).toBe("submit-failed");
  });
});

describe("midnightConfigFromEnv", () => {
  const seed = "11".repeat(32);
  it("defaults to Preview with the local proof server", () => {
    const config = midnightConfigFromEnv({ MIDNIGHT_WALLET_SEED: seed, MIDNIGHT_CONTRACT_ADDRESS: "abc" });
    expect(config).toMatchObject({
      networkId: "preview",
      indexerUrl: "https://indexer.preview.midnight.network/api/v4/graphql",
      proofServerUrl: "http://localhost:6300",
      contractAddress: "abc",
    });
  });
  it("prefers the dev container's PROOF_SERVER_URL", () => {
    const config = midnightConfigFromEnv({
      MIDNIGHT_WALLET_SEED: seed,
      PROOF_SERVER_URL: "http://proof-server:6300",
      MIDNIGHT_PROOF_SERVER_URL: "http://localhost:6300",
    });
    expect(config.proofServerUrl).toBe("http://proof-server:6300");
  });
  it("needs a Blockfrost project for Preprod", () => {
    expect(() => midnightConfigFromEnv({ MIDNIGHT_WALLET_SEED: seed, MIDNIGHT_NETWORK: "preprod" })).toThrow(
      "MIDNIGHT_BLOCKFROST_PROJECT_ID",
    );
  });
  it("needs a wallet seed", () => {
    expect(() => midnightConfigFromEnv({})).toThrow("MIDNIGHT_WALLET_SEED");
  });
});
