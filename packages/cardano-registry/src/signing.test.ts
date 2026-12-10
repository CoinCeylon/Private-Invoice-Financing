import assert from "node:assert/strict";
import { before, test } from "node:test";
import { DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, cst } from "@meshsdk/core";
import type { IFetcher, UTxO } from "@meshsdk/core";
import type { Signer, UnsignedTx } from "@invoice-veil/shared";
import { loadBlueprint } from "./blueprint.js";
import { createDemoSigner } from "./index.js";
import { createRegistry } from "./registry.js";
import { assembleSignedTransaction } from "./signing.js";
import { encodeDatum } from "./encoding.js";
import type { RegistryProvider } from "./provider.js";

// Public BIP-39 vectors: tests only; never fund these wallets.
const BUYER_WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const SUPPLIER_WORDS = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const LENDER_WORDS = "letter advice cage absurd amount doctor acoustic avoid letter advice cage above";
const script = loadBlueprint();
const invoiceKey = "11".repeat(32);
const commitment = "22".repeat(32);
const offlineFetcher = { fetchUTxOs: async () => [] } as unknown as IFetcher;
const parameters = { protocol: DEFAULT_PROTOCOL_PARAMETERS,
  costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST] };

let buyer: Signer;
let supplier: Signer;
let lender: Signer;
let registration: UnsignedTx;
let amendment: UnsignedTx;
let pledge: UnsignedTx;

function utxo(txHash: string, outputIndex: number, address: string, amount: UTxO["output"]["amount"], plutusData?: string): UTxO {
  return { input: { txHash, outputIndex }, output: { address, amount, plutusData } };
}

function funds(signers: Signer[]): UTxO[] {
  return signers.flatMap((signer, index) => [
    utxo((index * 2 + 1).toString(16).padStart(64, "0"), 0, signer.address, [{ unit: "lovelace", quantity: "30000000" }]),
    utxo((index * 2 + 2).toString(16).padStart(64, "0"), 0, signer.address, [{ unit: "lovelace", quantity: "5000000" }]),
  ]);
}

function provider(source?: UTxO): RegistryProvider {
  const walletFunds = funds([buyer, supplier, lender]);
  return {
    async fetchAddressUTxOs(address) {
      return address === script.address ? source ? [source] : [] : walletFunds.filter(item => item.output.address === address);
    },
    async fetchUTxOs() { return source ? [source] : []; },
    async parameters() { return parameters; },
    async evaluate(cbor, inputs) {
      return new cst.OfflineEvaluatorScalus(offlineFetcher, "preprod").evaluateTx(cbor, inputs);
    },
  };
}

before(async () => {
  [buyer, supplier, lender] = await Promise.all([
    createDemoSigner(BUYER_WORDS), createDemoSigner(SUPPLIER_WORDS), createDemoSigner(LENDER_WORDS),
  ]);
  registration = await createRegistry(script, provider()).register({
    invoiceKey, commitment, supplier: supplier.keyHash, buyer: buyer.keyHash,
  });
  const record = utxo("10".repeat(32), 0, script.address, [
    { unit: "lovelace", quantity: "3000000" }, { unit: script.policyId + invoiceKey, quantity: "1" },
  ], encodeDatum({ invoiceKey, commitment, supplier: supplier.keyHash, buyer: buyer.keyHash,
    lender: null, state: "Available", version: 0 }));
  amendment = await createRegistry(script, provider(record)).amend(invoiceKey, "33".repeat(32));
  pledge = await createRegistry(script, provider(record)).pledge(invoiceKey, lender.keyHash);
});

test("demo signer derivation is deterministic, independent and matches its enterprise address", async () => {
  const again = await createDemoSigner(BUYER_WORDS);
  assert.equal(again.keyHash, buyer.keyHash);
  assert.equal(again.address, buyer.address);
  assert.notEqual(buyer.keyHash, supplier.keyHash);
  assert.match(buyer.keyHash, /^[0-9a-f]{56}$/);
  assert.match(buyer.address, /^addr_test1/);
});

test("invalid mnemonic fails closed without exposing its contents", async () => {
  const secret = "not a valid secret mnemonic";
  await assert.rejects(createDemoSigner(secret), error => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /not a valid secret/);
    return true;
  });
});

test("single and partial multi-party signatures preserve body, scripts and redeemers", async () => {
  const beforeCbor = registration.cbor;
  const buyerWitness = await buyer.sign(registration);
  const signedRegistration = assembleSignedTransaction(registration, [buyerWitness], parameters);
  assert.equal(registration.cbor, beforeCbor);
  assert.equal(cst.deserializeTx(signedRegistration).body().hash(), registration.txId);
  assert.equal(cst.deserializeTx(signedRegistration).witnessSet().vkeys()?.size(), 1);

  for (const [tx, signers] of [[amendment, [buyer, supplier]], [pledge, [supplier, lender]]] as const) {
    const original = cst.deserializeTx(tx.cbor);
    const witnesses = await Promise.all(signers.map(signer => signer.sign(tx)));
    const signed = cst.deserializeTx(assembleSignedTransaction(tx, witnesses, parameters));
    assert.equal(signed.body().hash(), tx.txId);
    assert.equal(signed.witnessSet().vkeys()?.size(), 2);
    assert.equal(signed.witnessSet().plutusV3Scripts()?.toCbor(), original.witnessSet().plutusV3Scripts()?.toCbor());
    assert.equal(signed.witnessSet().redeemers()?.toCbor(), original.witnessSet().redeemers()?.toCbor());
  }
});

test("witness assembly deduplicates identical witnesses and rejects missing or incorrect signers", async () => {
  const buyerWitness = await buyer.sign(registration);
  const duplicate = assembleSignedTransaction(registration, [buyerWitness, buyerWitness], parameters);
  assert.equal(cst.deserializeTx(duplicate).witnessSet().vkeys()?.size(), 1);
  await assert.rejects(Promise.resolve().then(async () => assembleSignedTransaction(amendment, [await buyer.sign(amendment)], parameters)),
    { code: "missing-signature" });

  const misleading = { ...registration, requiredSigners: [...registration.requiredSigners, lender.keyHash] };
  const unrelated = await lender.sign(misleading);
  await assert.rejects(Promise.resolve().then(() => assembleSignedTransaction(registration,
    [buyerWitness, unrelated], parameters)), { code: "missing-signature" });
});

test("witness assembly rejects malformed, cross-transaction and invalid signatures", async () => {
  await assert.rejects(Promise.resolve().then(() => assembleSignedTransaction(registration, ["00"], parameters)),
    { code: "submit-failed" });
  const other = await createRegistry(script, provider()).register({
    invoiceKey: "99".repeat(32), commitment, supplier: supplier.keyHash, buyer: buyer.keyHash,
  });
  await assert.rejects(Promise.resolve().then(async () => assembleSignedTransaction(registration,
    [await buyer.sign(other)], parameters)), { code: "submit-failed" });

  const witnessSet = cst.TransactionWitnessSet.fromCbor(cst.HexBlob(await buyer.sign(registration)));
  const value = witnessSet.vkeys()!.values()[0];
  const signature = value.signature();
  const changed = (signature[0] === "0" ? "1" : "0") + signature.slice(1);
  witnessSet.setVkeys(cst.CborSet.fromCore([[value.vkey(), cst.Ed25519SignatureHex(changed)]], cst.VkeyWitness.fromCore));
  await assert.rejects(Promise.resolve().then(() => assembleSignedTransaction(registration,
    [witnessSet.toCbor()], parameters)), { code: "submit-failed" });
});

test("witness assembly rejects insufficient final fee and changed transaction identity", async () => {
  const witness = await buyer.sign(registration);
  await assert.rejects(Promise.resolve().then(() => assembleSignedTransaction(registration, [witness], {
    ...parameters, protocol: { ...parameters.protocol, minFeeB: Number(parameters.protocol.minFeeB) + 100_000_000 },
  })), { code: "submit-failed" });
  await assert.rejects(Promise.resolve().then(() => assembleSignedTransaction({ ...registration, txId: "ff".repeat(32) },
    [witness], parameters)), { code: "submit-failed" });
});

test("registry submit assembles once, preserves the expected ID and returns an acceptance receipt", async () => {
  let submittedCbor = "";
  let expected = "";
  const submitting: RegistryProvider = { ...provider(), async submitTx(cbor, txId) {
    submittedCbor = cbor;
    expected = txId;
    return txId;
  } };
  const witness = await buyer.sign(registration);
  const receipt = await createRegistry(script, submitting).submit(registration, [witness]);
  assert.equal(receipt.txId, registration.txId);
  assert.match(receipt.submittedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(expected, registration.txId);
  assert.equal(cst.deserializeTx(submittedCbor).body().hash(), registration.txId);
  assert.equal(cst.deserializeTx(submittedCbor).witnessSet().vkeys()?.size(), 1);

  const mismatch: RegistryProvider = { ...provider(), async submitTx() { return "ff".repeat(32); } };
  await assert.rejects(createRegistry(script, mismatch).submit(registration, [witness]), { code: "submit-failed" });
});
