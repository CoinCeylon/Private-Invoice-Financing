import { createHash, randomBytes } from "node:crypto";
import { runLifecycle } from "./lifecycle.mjs";
import { chmod, mkdir, readdir, readFile, rmdir, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { AppWallet, MeshTxBuilder, cst, getOutputMinLovelace, resolveTxHash } from "@meshsdk/core";
import { createDemoSigner } from "../dist/index.js";
import { loadBlueprint } from "../dist/blueprint.js";
import { encodeDatum } from "../dist/encoding.js";
import { providerFromEnvironment } from "../dist/provider.js";
import { createRegistry } from "../dist/registry.js";
import { buildDistribution } from "../dist/distribution.js";
import { canSubmitPledge, normalizeRecoveryState, recoveryEligibility, recoveryExecutionAuthorization,
  recoveryPlanHash } from "../dist/recovery.js";
import { verifyConfirmedRecoveryEvidence, verifyGenuineSecondPledgeEvidence,
  verifyHistoricalPledgeEvents, verifyPledgeContext, pledgeAcceptance, balancePledgeEvaluation } from "../dist/liveVerification.js";
import { compareRedeemerBudgets, decodeCstOutput, normalizeRedeemerPurpose } from "../dist/ledgerDiagnostics.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WALLET_DIR = path.join(ROOT, ".cardano-wallets");
const WALLET_FILE = path.join(WALLET_DIR, "demo-wallets.json");
const RUN_DIR = path.join(WALLET_DIR, "runs");
const BLUEPRINT = path.join(ROOT, "contracts/cardano/plutus.json");
const REVIEWED_HASH = "a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c";
const REVIEWED_BLUEPRINT = "4125b45559707fd8d57606699efd53bac95324ea4b4d0413f9009b6e491873b3";
const PUBLIC_TEST_MNEMONICS = new Set([
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
  "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
]);

function stop(message) {
  throw new Error(message);
}

async function exists(file) {
  try { await stat(file); return true; } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function blueprintIdentity() {
  const bytes = await readFile(BLUEPRINT);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const script = loadBlueprint();
  if (script.policyId !== REVIEWED_HASH || checksum !== REVIEWED_BLUEPRINT) {
    stop("The local validator or blueprint does not match the reviewed Phase 3 identity.");
  }
  return { script, checksum };
}

function requirePreprod(live = false) {
  if (process.env.CARDANO_NETWORK !== "preprod") stop("CARDANO_NETWORK must explicitly be preprod.");
  providerFromEnvironment(process.env);
  if (live && process.env.CARDANO_LIVE_TEST !== "true") {
    stop("Live execution is disabled. Set CARDANO_LIVE_TEST=true only for an approved Preprod run.");
  }
}

async function loadMnemonics() {
  const environment = {
    buyer: process.env.CARDANO_BUYER_MNEMONIC,
    supplier: process.env.CARDANO_SUPPLIER_MNEMONIC,
    lender: process.env.CARDANO_LENDER_A_MNEMONIC,
  };
  let values;
  if (Object.values(environment).every(value => typeof value === "string" && value.trim())) {
    values = environment;
  } else {
    if (!await exists(WALLET_FILE)) stop("Run wallet:setup or configure the three demo mnemonic environment variables.");
    const stored = JSON.parse(await readFile(WALLET_FILE, "utf8"));
    values = { buyer: stored.buyer, supplier: stored.supplier, lender: stored.lender };
  }
  for (const [role, mnemonic] of Object.entries(values)) {
    if (typeof mnemonic !== "string" || PUBLIC_TEST_MNEMONICS.has(mnemonic.trim())) {
      stop(`${role} must use a dedicated private testnet wallet, not a public test fixture.`);
    }
  }
  return values;
}

async function signersFrom(mnemonics) {
  const entries = await Promise.all(Object.entries(mnemonics).map(async ([role, mnemonic]) =>
    [role, await createDemoSigner(mnemonic)]));
  const signers = Object.fromEntries(entries);
  if (new Set(Object.values(signers).map(signer => signer.keyHash)).size !== 3) {
    stop("Buyer, supplier and lender wallets must be independent.");
  }
  return signers;
}

async function setup() {
  if (await exists(WALLET_FILE)) stop(`Refusing to overwrite existing wallet credentials at ${WALLET_FILE}.`);
  await mkdir(WALLET_DIR, { recursive: true, mode: 0o700 });
  await chmod(WALLET_DIR, 0o700);
  const mnemonics = {
    buyer: AppWallet.brew(256).join(" "),
    supplier: AppWallet.brew(256).join(" "),
    lender: AppWallet.brew(256).join(" "),
  };
  const signers = await signersFrom(mnemonics);
  await writeFile(WALLET_FILE, JSON.stringify(mnemonics, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await chmod(WALLET_FILE, 0o600);
  console.log(JSON.stringify({
    storedAt: WALLET_FILE,
    derivationPath: "m/1852'/1815'/0'/0/0",
    wallets: Object.fromEntries(Object.entries(signers).map(([role, signer]) =>
      [role, { keyHash: signer.keyHash, enterpriseAddress: signer.address }])),
    warning: "Mnemonic words were stored locally and were not printed. Back up the ignored file securely.",
  }, null, 2));
}

function lovelace(utxo) {
  return BigInt(utxo.output.amount.find(asset => asset.unit === "lovelace")?.quantity ?? "0");
}

async function readinessData(provider, signers, script) {
  const parameters = await provider.parameters();
  const p = parameters.protocol;
  const maximumFee = BigInt(p.minFeeA) * BigInt(p.maxTxSize) + BigInt(p.minFeeB) +
    BigInt(Math.ceil(Number(p.maxTxExMem) * p.priceMem + Number(p.maxTxExSteps) * p.priceStep));
  const minimumCollateral = (maximumFee * BigInt(p.collateralPercent) + 99n) / 100n;
  const sampleDatum = encodeDatum({ invoiceKey: "00".repeat(32), commitment: "00".repeat(32),
    supplier: "00".repeat(28), buyer: "00".repeat(28), lender: null, state: "Available", version: 0 });
  const minimumRegistryOutput = getOutputMinLovelace({
    address: script.address,
    amount: [{ unit: script.policyId + "00".repeat(32), quantity: "1" }],
    datum: { type: "Inline", data: { content: sampleDatum, type: "CBOR" } },
  }, p.coinsPerUtxoSize);
  const wallets = {};
  for (const [role, signer] of Object.entries(signers)) {
    const utxos = await provider.fetchAddressUTxOs(signer.address);
    const usable = utxos.filter(utxo => !utxo.output.scriptRef && !utxo.output.scriptHash &&
      !utxo.output.amount.some(asset => asset.unit.startsWith(script.policyId)));
    const collateral = usable.filter(utxo => utxo.output.amount.length === 1 && lovelace(utxo) >= minimumCollateral)
      .sort((a, b) => lovelace(a) < lovelace(b) ? -1 : 1);
    const selected = collateral[0];
    const funding = usable.filter(utxo => !selected || utxo.input.txHash !== selected.input.txHash ||
      utxo.input.outputIndex !== selected.input.outputIndex);
    const fundingLovelace = funding.reduce((total, utxo) => total + lovelace(utxo), 0n);
    wallets[role] = {
      keyHash: signer.keyHash,
      enterpriseAddress: signer.address,
      availableLovelace: utxos.reduce((total, utxo) => total + lovelace(utxo), 0n).toString(),
      usableFundingUtxos: usable.length,
      suitableCollateralUtxos: collateral.length,
      conservativeMaximumFee: maximumFee.toString(),
      minimumCollateral: minimumCollateral.toString(),
      minimumRegistryOutput: minimumRegistryOutput.toString(),
      ready: Boolean(selected) && funding.length > 0 && fundingLovelace >= maximumFee + minimumRegistryOutput,
    };
  }
  return { parameters, wallets };
}

async function readiness() {
  requirePreprod(false);
  const mnemonics = await loadMnemonics();
  const signers = await signersFrom(mnemonics);
  const { script, checksum } = await blueprintIdentity();
  const provider = providerFromEnvironment(process.env);
  const data = await readinessData(provider, signers, script);
  console.log(JSON.stringify({ network: "preprod", validatorHash: script.policyId,
    provider: process.env.CARDANO_PROVIDER, blueprintSha256: checksum, wallets: data.wallets,
    note: "This is a conservative protocol-derived readiness bound; each builder and provider evaluation remains authoritative." }, null, 2));
  return { ...data, signers, script };
}

async function verifyProvider() {
  requirePreprod(false);
  const provider = providerFromEnvironment(process.env);
  const latest = await provider.fetchLatestBlock();
  const parameters = await provider.parameters();
  const evaluatorNetwork = await provider.verifyNetwork?.();
  if (!latest || parameters.costModels[2].length === 0) stop("The configured provider did not return a usable Preprod Plutus V3 configuration.");
  console.log(JSON.stringify({
    network: "preprod", provider: process.env.CARDANO_PROVIDER, evaluator: provider.evaluatorName,
    latestBlock: { hash: latest.hash, height: latest.height, slot: latest.slot },
    evaluatorNetwork,
    protocol: {
      coinsPerUtxoSize: parameters.protocol.coinsPerUtxoSize,
      collateralPercent: parameters.protocol.collateralPercent,
      maxCollateralInputs: parameters.protocol.maxCollateralInputs,
      maxTxExMem: parameters.protocol.maxTxExMem,
      maxTxExSteps: parameters.protocol.maxTxExSteps,
      priceMem: parameters.protocol.priceMem,
      priceStep: parameters.protocol.priceStep,
      plutusV3CostModelLength: parameters.costModels[2].length,
    },
    note: "Read-only provider verification; no wallet credentials or transactions were used.",
  }, null, 2));
}

/**
 * Build and evaluate one synthetic registration using current provider data.
 * This command deliberately stops before signing, submitting, or writing a run manifest.
 */
async function evaluateProvider() {
  requirePreprod(false);
  const mnemonics = await loadMnemonics();
  const signers = await signersFrom(mnemonics);
  const { script, checksum } = await blueprintIdentity();
  const provider = providerFromEnvironment(process.env);
  const evaluatorNetwork = await provider.verifyNetwork?.();
  const registry = createRegistry(script, provider);
  const tx = await registry.register({
    invoiceKey: randomBytes(32).toString("hex"),
    commitment: randomBytes(32).toString("hex"),
    supplier: signers.supplier.keyHash,
    buyer: signers.buyer.keyHash,
  });
  console.log(JSON.stringify({
    network: "preprod", provider: process.env.CARDANO_PROVIDER, evaluator: provider.evaluatorName,
    validatorHash: script.policyId, blueprintSha256: checksum,
    evaluatorNetwork,
    status: "evaluated", ...transactionMetrics(tx),
    note: "Read-only synthetic registration evaluation; no signature, submission, or run manifest was created.",
  }, null, 2));
}

async function prepare() {
  requirePreprod(true);
  const role = process.argv[3];
  if (!new Set(["buyer", "supplier", "lender"]).has(role)) {
    stop("Usage: pnpm wallet:prepare -- <buyer|supplier|lender>");
  }
  const { parameters, signers } = await readiness();
  const signer = signers[role];
  const provider = providerFromEnvironment(process.env);
  const utxos = await provider.fetchAddressUTxOs(signer.address);
  if (utxos.length !== 1) stop("Preparation is only intended for a wallet with exactly one UTxO.");
  const p = parameters.protocol;
  const maximumFee = BigInt(p.minFeeA) * BigInt(p.maxTxSize) + BigInt(p.minFeeB) +
    BigInt(Math.ceil(Number(p.maxTxExMem) * p.priceMem + Number(p.maxTxExSteps) * p.priceStep));
  const collateral = (maximumFee * BigInt(p.collateralPercent) + 99n) / 100n;
  const builder = new MeshTxBuilder({ params: p }).setNetwork(parameters.costModels);
  builder.selectUtxosFrom(utxos).txOut(signer.address, [{ unit: "lovelace", quantity: collateral.toString() }])
    .requiredSignerHash(signer.keyHash).changeAddress(signer.address);
  const cbor = await builder.complete();
  const tx = { cbor, txId: resolveTxHash(cbor), requiredSigners: [signer.keyHash] };
  const registry = createRegistry(loadBlueprint(), provider);
  const receipt = await registry.submit(tx, [await signer.sign(tx)]);
  const timeout = Number(process.env.CARDANO_CONFIRMATION_TIMEOUT_MS ?? "120000");
  const confirmation = await registry.awaitConfirmation(receipt.txId, timeout);
  console.log(JSON.stringify({ network: "preprod", role, txId: receipt.txId, confirmation,
    provider: process.env.CARDANO_PROVIDER,
    result: confirmation.confirmed ? "wallet UTxO split confirmed" : "pending; reconcile this transaction before retrying" }, null, 2));
}

function transactionMetrics(tx) {
  const decoded = cst.deserializeTx(tx.cbor);
  return {
    txId: tx.txId,
    fee: decoded.body().fee().toString(),
    executionBudgets: (decoded.witnessSet().redeemers()?.values() ?? []).map(redeemer => ({
      memory: redeemer.exUnits().mem().toString(), steps: redeemer.exUnits().steps().toString(),
    })),
  };
}

function stringifyCst(value) {
  try {
    if (value === undefined || value === null) return undefined;
    const core = typeof value.toCore === "function" ? value.toCore() : value;
    return typeof core.toString === "function" ? core.toString() : String(core);
  } catch { return undefined; }
}

function cstRefs(collection) {
  try {
    return [...(collection?.values?.() ?? [])].map(input => {
      const txHash = stringifyCst(input.transactionId?.() ?? input.txId?.());
      const outputIndex = stringifyCst(input.index?.() ?? input.outputIndex?.());
      return txHash && outputIndex !== undefined ? `${txHash}#${outputIndex}` : "unverified";
    });
  } catch { return "unverified"; }
}

function optionalBodyValue(body, method) {
  try { return typeof body?.[method] === "function" ? body[method]() : undefined; } catch { return undefined; }
}

function addAmounts(target, amounts, multiplier = 1n) {
  for (const amount of amounts ?? []) {
    const previous = target.get(amount.unit) ?? 0n;
    target.set(amount.unit, previous + BigInt(amount.quantity) * multiplier);
  }
}

function valueConservation(inputUtxos, outputs, fee) {
  if (!Array.isArray(inputUtxos) || !Array.isArray(outputs) || !/^\d+$/.test(String(fee))) return "unverified";
  const consumed = new Map();
  const produced = new Map();
  for (const input of inputUtxos) addAmounts(consumed, input.output.amount);
  for (const output of outputs) addAmounts(produced, output.assets);
  addAmounts(produced, [{ unit: "lovelace", quantity: String(fee) }]);
  const units = new Set([...consumed.keys(), ...produced.keys()]);
  const differences = Object.fromEntries([...units]
    .map(unit => [unit, (consumed.get(unit) ?? 0n) - (produced.get(unit) ?? 0n)])
    .filter(([, value]) => value !== 0n)
    .map(([unit, value]) => [unit, value.toString()]));
  return { matches: Object.keys(differences).length === 0, differences };
}

function registryTokenConservation(inputUtxos, outputs, policyId, invoiceKey) {
  if (!Array.isArray(inputUtxos) || !Array.isArray(outputs)) return "unverified";
  const expectedUnit = policyId + invoiceKey;
  const inputAmounts = inputUtxos.flatMap(input => input.output.amount).filter(asset => asset.unit.startsWith(policyId));
  const outputAmounts = outputs.flatMap(output => output.assets).filter(asset => asset.unit.startsWith(policyId));
  const inputExpected = inputAmounts.find(asset => asset.unit === expectedUnit)?.quantity ?? "0";
  const outputExpected = outputAmounts.find(asset => asset.unit === expectedUnit)?.quantity ?? "0";
  const unexpected = [...new Set([...inputAmounts, ...outputAmounts].map(asset => asset.unit))].filter(unit => unit !== expectedUnit);
  return { expectedUnit, inputQuantity: inputExpected, outputQuantity: outputExpected,
    exactlyOnePreserved: inputExpected === "1" && outputExpected === "1" && unexpected.length === 0,
    unexpectedRegistryUnits: unexpected };
}

function decodedPledgeEvidence(cbor, recordedTxId, script, coinsPerUtxoSize) {
  const decoded = cst.deserializeTx(cbor);
  const body = decoded.body();
  const witnesses = decoded.witnessSet();
  const redeemers = witnesses.redeemers?.()?.values?.() ?? [];
  const budgets = [...redeemers].map(redeemer => ({
    purpose: normalizeRedeemerPurpose(redeemer.tag?.()),
    index: stringifyCst(redeemer.index?.()) ?? "unverified",
    memory: stringifyCst(redeemer.exUnits?.().mem?.()) ?? "unverified",
    steps: stringifyCst(redeemer.exUnits?.().steps?.()) ?? "unverified",
  }));
  const inputRefs = cstRefs(body.inputs?.());
  const collateralRefs = cstRefs(optionalBodyValue(body, "collateral"));
  const referenceRefs = cstRefs(optionalBodyValue(body, "referenceInputs"));
  const inputSet = new Set(Array.isArray(inputRefs) ? inputRefs : []);
  const collateralSet = new Set(Array.isArray(collateralRefs) ? collateralRefs : []);
  const overlap = [...inputSet].filter(ref => collateralSet.has(ref));
  const validity = {
    start: optionalBodyValue(body, "validityStartInterval") === undefined ? "absent" : stringifyCst(optionalBodyValue(body, "validityStartInterval")),
    ttl: optionalBodyValue(body, "ttl") === undefined ? "absent" : stringifyCst(optionalBodyValue(body, "ttl")),
  };
  const outputs = [...(body.outputs?.().values?.() ?? [])].map(output => {
    const decoded = decodeCstOutput(output, coinsPerUtxoSize);
    return { ...decoded, registry: decoded.address === script.address };
  });
  const fee = stringifyCst(body.fee?.()) ?? "unverified";
  return {
    bodyHash: resolveTxHash(cbor), recordedTxId,
    bodyHashMatchesRecordedTxId: resolveTxHash(cbor) === recordedTxId,
    sizeBytes: Buffer.from(cbor, "hex").length,
    fee,
    inputs: inputRefs,
    collateral: collateralRefs,
    referenceInputs: referenceRefs,
    inputCollateralOverlap: overlap,
    outputs,
    redeemers: budgets,
    requiredSigners: [...(body.requiredSigners?.()?.values?.() ?? [])].map(value => stringifyCst(value)),
    scriptVersion: "Plutus V3 (reviewed blueprint)", scriptIdentity: script.policyId,
    scriptIntegrityHash: stringifyCst(optionalBodyValue(body, "scriptDataHash")) ?? "unverified",
    scriptIntegrityVerification: "unverified",
    totalCollateral: stringifyCst(optionalBodyValue(body, "totalCollateral")) ?? "absent",
    collateralReturn: optionalBodyValue(body, "collateralReturn")
      ? decodeCstOutput(optionalBodyValue(body, "collateralReturn"), coinsPerUtxoSize)
      : "absent",
    mint: [...(optionalBodyValue(body, "mint") ?? new Map())].map(([unit, quantity]) => ({ unit: String(unit), quantity: String(quantity) })),
    validity,
  };
}

async function diagnosePledge() {
  requirePreprod(false);
  const configuredManifest = process.env.CARDANO_SMOKE_MANIFEST;
  if (!configuredManifest) stop("CARDANO_SMOKE_MANIFEST must point to the recorded smoke manifest.");
  const manifestFile = path.resolve(configuredManifest);
  if (!manifestFile.startsWith(RUN_DIR + path.sep)) stop("Smoke manifests must remain inside .cardano-wallets/runs.");
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  const { script, checksum } = await blueprintIdentity();
  validateSmokeManifest(manifest, script, checksum);
  if (typeof manifest.pledgeTxId !== "string" || !manifest.pledgeUnsigned?.cbor) {
    stop("The smoke manifest does not contain an exact recorded unsigned pledge transaction.");
  }
  const provider = providerFromEnvironment(process.env);
  const evaluatorNetwork = await provider.verifyNetwork?.();
  const registry = createRegistry(script, provider);
  const parameters = await provider.parameters();
  const evidence = decodedPledgeEvidence(manifest.pledgeUnsigned.cbor, manifest.pledgeTxId, script,
    parameters.protocol.coinsPerUtxoSize);
  const refs = [...new Set([...(Array.isArray(evidence.inputs) ? evidence.inputs : []),
    ...(Array.isArray(evidence.collateral) ? evidence.collateral : [])])];
  const ledgerInputs = [];
  const consumedInputs = [];
  const collateralInputs = [];
  const availability = [];
  for (const ref of refs) {
    const match = /^(\S+)#(\d+)$/.exec(ref);
    if (!match) continue;
    const rows = await provider.fetchUTxOs(match[1], Number(match[2]));
    const isCollateral = Array.isArray(evidence.collateral) && evidence.collateral.includes(ref);
    availability.push({ ref, role: isCollateral ? "collateral" : "input", available: rows.length > 0 });
    ledgerInputs.push(...rows);
    (isCollateral ? collateralInputs : consumedInputs).push(...rows);
  }
  let evaluation;
  try {
    evaluation = await provider.evaluate(manifest.pledgeUnsigned.cbor, ledgerInputs);
  } catch (error) {
    evaluation = { error: { code: error?.code ?? "provider-unavailable", category: error?.message ?? "evaluation failed" } };
  }
  const encodedBudgets = Array.isArray(evidence.redeemers) ? evidence.redeemers.map(item => ({
    purpose: item.purpose, index: item.index, memory: item.memory, steps: item.steps,
  })) : "unverified";
  const budgetComparison = (() => {
    if (!Array.isArray(encodedBudgets) || !Array.isArray(evaluation)) return "unverified";
    const current = evaluation.map(item => ({
      purpose: normalizeRedeemerPurpose(item.tag), index: String(item.index), memory: String(item.budget?.mem), steps: String(item.budget?.steps),
    }));
    const expected = encodedBudgets.map(item => ({ purpose: normalizeRedeemerPurpose(item.purpose), index: String(item.index), memory: String(item.memory), steps: String(item.steps) }));
    return { ...compareRedeemerBudgets(expected, current), encoded: expected, current };
  })();
  const entry = await registry.getEntry(manifest.invoiceKey).catch(() => null);
  const recordedIo = provider.fetchTransactionIO ? await provider.fetchTransactionIO(manifest.pledgeTxId).catch(() => null) : null;
  const feeBound = evidence.fee === "unverified" ? "unverified" :
    (BigInt(parameters.protocol.minFeeA) * BigInt(evidence.sizeBytes) + BigInt(parameters.protocol.minFeeB)).toString();
  const registryOutput = recordedIo?.outputs?.find(output => output.output.address === script.address);
  const registryAda = registryOutput?.output.amount?.find(asset => asset.unit === "lovelace")?.quantity;
  const conservation = valueConservation(consumedInputs, evidence.outputs, evidence.fee);
  const tokenConservation = registryTokenConservation(consumedInputs, evidence.outputs, script.policyId, manifest.invoiceKey);
  const availableCollateral = collateralInputs.reduce((total, input) => total + BigInt(input.output.amount.find(asset => asset.unit === "lovelace")?.quantity ?? "0"), 0n);
  const requiredCollateral = /^\d+$/.test(String(evidence.fee))
    ? (BigInt(evidence.fee) * BigInt(parameters.protocol.collateralPercent) + 99n) / 100n : null;
  let freshPreview;
  try {
    const fresh = await registry.pledge(manifest.invoiceKey, manifest.signers.lender);
    const freshEvidence = decodedPledgeEvidence(fresh.cbor, fresh.txId, script, parameters.protocol.coinsPerUtxoSize);
    const freshEvaluation = await provider.evaluate(fresh.cbor, []);
    const oldOutput = evidence.outputs.find(output => output.registry);
    const newOutput = freshEvidence.outputs.find(output => output.registry);
    freshPreview = {
      txId: fresh.txId,
      transaction: freshEvidence,
      evaluation: freshEvaluation,
      differences: { fee: [evidence.fee, freshEvidence.fee], sizeBytes: [evidence.sizeBytes, freshEvidence.sizeBytes],
        registryLovelace: [oldOutput?.actualLovelace ?? "unverified", newOutput?.actualLovelace ?? "unverified"],
        registryMinimumLovelace: [oldOutput?.minimumLovelace ?? "unverified", newOutput?.minimumLovelace ?? "unverified"],
        assets: [oldOutput?.assets ?? "unverified", newOutput?.assets ?? "unverified"],
        integrityHash: [evidence.scriptIntegrityHash, freshEvidence.scriptIntegrityHash] },
    };
  } catch (error) {
    freshPreview = { status: "unavailable", code: error?.code ?? "provider-unavailable", detail: error?.message ?? "fresh unsigned pledge preview failed" };
  }
  console.log(JSON.stringify({
    mode: "read-only", network: "preprod", provider: process.env.CARDANO_PROVIDER,
    evaluator: provider.evaluatorName, evaluatorNetwork, manifest: manifestFile,
    reviewedIdentity: { validatorHash: script.policyId, blueprintSha256: checksum, scriptAddress: script.address },
    transaction: evidence,
    ledger: { inputAvailability: availability, recordedTransactionIndexed: Boolean(recordedIo),
      valueConservation: conservation, registryTokenConservation: tokenConservation,
      registryEntry: entry ? { state: entry.state, utxoRef: entry.utxoRef, commitment: entry.commitment,
        supplier: entry.supplier, buyer: entry.buyer, lender: entry.lender ?? null } : null },
    signers: { requiredByBody: evidence.requiredSigners, expectedSupplier: manifest.signers.supplier,
      expectedLender: manifest.signers.lender, fundingInputOwnership: "unverified without wallet address derivation",
      collateralInputOwnership: "unverified without wallet address derivation" },
    evaluation: { encodedBudgets, current: evaluation, budgetComparison },
    freshUnsignedPledgePreview: freshPreview,
    limits: { fee: evidence.fee, minimumFeeBound: feeBound,
      minimumFeeStatus: "lower-bound only; final signed witness size is not verified",
      transactionSizeBytes: evidence.sizeBytes, maximumTransactionSizeBytes: parameters.protocol.maxTxSize,
      maximumExecutionUnits: { memory: parameters.protocol.maxTxExMem, steps: parameters.protocol.maxTxExSteps },
      recordedRegistryOutputLovelace: registryAda ?? "unverified",
      collateral: { availableLovelace: availableCollateral.toString(), requiredLovelace: requiredCollateral?.toString() ?? "unverified",
        encodedTotalCollateral: evidence.totalCollateral },
      outputMinAda: evidence.outputs.map(output => ({ address: output.address, actual: output.actualLovelace,
        required: output.minimumLovelace, difference: output.difference, satisfied: BigInt(output.difference) >= 0n })),
      tokenConservation: tokenConservation === "unverified" ? "unverified" : tokenConservation.exactlyOnePreserved },
    conclusion: "Read-only evidence only; no exact root cause is claimed without a definite ledger/provider result.",
  }, null, 2));
}

function recoveryArgs() {
  const args = process.argv.slice(3);
  let execute = false;
  for (const arg of args) {
    if (arg === "--execute") execute = true;
    else stop("Usage: preprod:recover-pledge [-- --execute]");
  }
  return { execute };
}

function recoveryPlanPath() {
  const configured = process.env.CARDANO_RECOVERY_PLAN;
  if (configured) {
    const resolved = path.resolve(configured);
    if (!resolved.startsWith(RUN_DIR + path.sep)) stop("Recovery plans must remain inside .cardano-wallets/runs.");
    return resolved;
  }
  return path.join(RUN_DIR, `pledge-recovery-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.json`);
}

async function writeRecoveryPlan(file, plan) {
  await mkdir(RUN_DIR, { recursive: true, mode: 0o700 });
  // wx makes plan creation atomic and never overwrites an approved or prior plan.
  await writeFile(file, JSON.stringify(plan, null, 2) + "\n", { mode: 0o600, flag: "wx" });
}

async function recoverPledge() {
  const { execute } = recoveryArgs();
  requirePreprod(execute);
  const configuredManifest = process.env.CARDANO_SMOKE_MANIFEST;
  if (!configuredManifest) stop("CARDANO_SMOKE_MANIFEST must point to the recorded smoke manifest.");
  const manifestFile = path.resolve(configuredManifest);
  if (!manifestFile.startsWith(RUN_DIR + path.sep)) stop("Smoke manifests must remain inside .cardano-wallets/runs.");
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  const { script, checksum } = await blueprintIdentity();
  // Recovery never reads wallet credentials in planning mode.
  validateSmokeManifest(manifest, script, checksum);
  if (typeof manifest.registrationTxId !== "string" ||
      manifest.registrationConfirmation?.confirmed !== true ||
      typeof manifest.pledgeTxId !== "string" || !manifest.pledgeUnsigned?.cbor ||
      typeof manifest.availableUtxoRef !== "string") {
    stop("The manifest does not contain a confirmed registration, exact failed pledge, and authenticated Available UTxO.");
  }
  const configuredPlan = recoveryPlanPath();
  if (execute) {
    if (!await exists(configuredPlan)) stop("CARDANO_RECOVERY_PLAN must point to an existing recovery plan for execution.");
    const plan = JSON.parse(await readFile(configuredPlan, "utf8"));
    if (plan.kind !== "pledge-recovery" || plan.version !== 1 || plan.status !== "planned" ||
        plan.network !== "preprod" || plan.provider !== process.env.CARDANO_PROVIDER ||
        plan.validatorHash !== script.policyId || plan.blueprintSha256 !== checksum || plan.scriptAddress !== script.address ||
        plan.planHash !== recoveryPlanHash(plan)) {
      stop("The recovery plan is malformed, stale, or has been changed.");
    }
    const authorization = recoveryExecutionAuthorization({ liveTest: process.env.CARDANO_LIVE_TEST,
      execute, approvedTxId: process.env.CARDANO_RECOVERY_APPROVED_TX_ID,
      approvedPlanHash: process.env.CARDANO_RECOVERY_APPROVED_PLAN_HASH, plan });
    if (!authorization.authorized) stop(`Explicit recovery authorization failed: ${authorization.reasons.join(", ")}.`);
    if (plan.originalPledgeTxId !== manifest.pledgeTxId || plan.invoiceKey !== manifest.invoiceKey ||
        plan.originalRegistryUtxoRef !== manifest.availableUtxoRef) {
      stop("The recovery plan does not match the recorded manifest identity.");
    }
    const provider = providerFromEnvironment(process.env);
    const { script: executionScript } = await blueprintIdentity();
    const registry = createRegistry(executionScript, provider);
    const currentEntry = await registry.getEntry(plan.invoiceKey);
    if (!currentEntry || currentEntry.state !== "Available" || currentEntry.utxoRef !== plan.originalRegistryUtxoRef ||
        currentEntry.commitment !== manifest.commitment) {
      stop("The recovery plan is stale: the authenticated Available UTxO or commitment changed.");
    }
    const originalNow = provider.fetchTransaction ? await provider.fetchTransaction(plan.originalPledgeTxId).catch(() => null) : null;
    if (originalNow) stop("The original pledge is now indexed; do not submit a replacement.");
    const mnemonics = await loadMnemonics();
    const signers = await signersFrom(mnemonics);
    if (signers.supplier.keyHash !== plan.signerHashes.supplier || signers.lender.keyHash !== plan.signerHashes.lender) {
      stop("Configured supplier/lender wallets do not match the approved recovery plan.");
    }
    // Rebuild and compare the exact approved replacement immediately before signing.
    const fresh = await registry.pledge(plan.invoiceKey, signers.lender.keyHash);
    if (fresh.txId !== plan.replacementTxId || fresh.cbor !== plan.replacementCbor) {
      stop("The approved replacement plan is stale; current provider data produced a different unsigned transaction.");
    }
    const tx = { cbor: plan.replacementCbor, txId: plan.replacementTxId,
      requiredSigners: plan.replacementRequiredSigners };
    if (!/^[0-9a-f]{64}$/.test(resolveTxHash(tx.cbor)) || resolveTxHash(tx.cbor) !== tx.txId) {
      stop("The approved replacement body hash is invalid.");
    }
    const lock = path.join(RUN_DIR, ".pledge-recovery.lock");
    try { await mkdir(lock, { mode: 0o700 }); } catch (error) {
      if (error?.code === "EEXIST") stop("Another pledge recovery is already in progress.");
      throw error;
    }
    const journalFile = `${configuredPlan}.journal.json`;
    const journal = { kind: "pledge-recovery-attempt", planHash: plan.planHash,
      originalPledgeTxId: plan.originalPledgeTxId, replacementTxId: plan.replacementTxId,
      status: "intent-persisted", createdAt: new Date().toISOString(),
      history: [{ status: "intent-persisted", at: new Date().toISOString() }] };
    try {
      await writeFile(journalFile, JSON.stringify(journal, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      const submission = await submitBuilt(registry, tx, [signers.supplier, signers.lender]);
      journal.status = "submitted";
      journal.submittedAt = submission.submittedAt;
      journal.history.push({ status: journal.status, at: new Date().toISOString() });
      await writeFile(journalFile, JSON.stringify(journal, null, 2) + "\n", { mode: 0o600 });
      const confirmation = await registry.awaitConfirmation(plan.replacementTxId,
        Number(process.env.CARDANO_CONFIRMATION_TIMEOUT_MS ?? "120000"));
      if (!confirmation.confirmed) {
        journal.status = "ambiguous";
        journal.confirmation = confirmation;
        journal.history.push({ status: journal.status, at: new Date().toISOString() });
        await writeFile(journalFile, JSON.stringify(journal, null, 2) + "\n", { mode: 0o600 });
        stop("Replacement submission remains unconfirmed; do not resubmit. Reconcile the journal and transaction ID.");
      }
      const pledged = await registry.getEntry(plan.invoiceKey);
      if (!pledged || pledged.state !== "Pledged" || pledged.lender !== plan.signerHashes.lender ||
          pledged.commitment !== plan.commitment) {
        stop("Confirmed replacement does not match the expected Pledged registry state.");
      }
      journal.status = "confirmed";
      journal.confirmation = confirmation;
      journal.pledgedUtxoRef = pledged.utxoRef;
      journal.history.push({ status: journal.status, at: new Date().toISOString() });
      await writeFile(journalFile, JSON.stringify(journal, null, 2) + "\n", { mode: 0o600 });
      console.log(JSON.stringify({ mode: "executed", plan: configuredPlan, journal: journalFile,
        replacementTxId: plan.replacementTxId, confirmation, status: "confirmed" }, null, 2));
    } catch (error) {
      if (journal.status === "intent-persisted") journal.status = "ambiguous";
      journal.error = { code: error?.code ?? "submit-failed", message: error?.message ?? "Recovery submission failed." };
      journal.history.push({ status: journal.status, at: new Date().toISOString(), error: journal.error });
      await writeFile(journalFile, JSON.stringify(journal, null, 2) + "\n", { mode: 0o600 }).catch(() => undefined);
      throw error;
    } finally {
      await rmdir(lock).catch(() => undefined);
    }
    return;
  }

  const provider = providerFromEnvironment(process.env);
  const registry = createRegistry(script, provider);
  const parameters = await provider.parameters();
  const original = decodedPledgeEvidence(manifest.pledgeUnsigned.cbor, manifest.pledgeTxId, script,
    parameters.protocol.coinsPerUtxoSize);
  const oldRegistryOutput = original.outputs.find(output => output.registry);
  if (!oldRegistryOutput || !/^[-]?\d+$/.test(String(oldRegistryOutput.difference))) {
    stop("The original pledge does not contain verifiable registry output min-ADA evidence.");
  }
  const shortfall = -BigInt(oldRegistryOutput.difference);
  const refs = [...new Set([...(Array.isArray(original.inputs) ? original.inputs : []),
    ...(Array.isArray(original.collateral) ? original.collateral : [])])];
  const ledgerInputs = [];
  const availability = [];
  for (const inputRef of refs) {
    const match = /^(\S+)#(\d+)$/.exec(inputRef);
    if (!match) continue;
    const rows = await provider.fetchUTxOs(match[1], Number(match[2]));
    availability.push({ ref: inputRef, available: rows.length > 0,
      role: original.collateral?.includes(inputRef) ? "collateral" : "input" });
    ledgerInputs.push(...rows);
  }
  const originalTx = provider.fetchTransaction ? await provider.fetchTransaction(manifest.pledgeTxId).catch(() => null) : null;
  const recordedIo = provider.fetchTransactionIO ? await provider.fetchTransactionIO(manifest.pledgeTxId).catch(() => null) : null;
  const entry = await registry.getEntry(manifest.invoiceKey);
  if (!entry || entry.state !== "Available" || entry.commitment !== manifest.commitment ||
      entry.utxoRef !== manifest.availableUtxoRef) {
    stop("The authenticated invoice is no longer Available at the recorded UTxO; recovery is not eligible.");
  }
  let originalEvaluation = null;
  try { originalEvaluation = await provider.evaluate(manifest.pledgeUnsigned.cbor, ledgerInputs); } catch { /* negative evaluation is evidence, not authorization alone */ }
  const allInputsAvailable = availability.length === refs.length && availability.every(item => item.available);
  const originalInvalid = shortfall > 0n && !originalTx?.validContract && original.bodyHashMatchesRecordedTxId && allInputsAvailable;
  const observation = recoveryEligibility({
    originalConfirmed: Boolean(manifest.pledgeConfirmation?.confirmed) || originalTx?.validContract === true,
    originalPending: Boolean(manifest.pledgeStatus === "submitted" || (originalTx && originalTx.validContract === undefined)),
    originalIndexed: Boolean(originalTx || recordedIo), originalInvalid,
    originalAvailableUtxoRef: manifest.availableUtxoRef, currentAvailableUtxoRef: entry.utxoRef,
    minAdaShortfall: shortfall, inputEvidenceAvailable: allInputsAvailable,
    mempoolStatus: "unsupported",
  });
  if (!observation.eligible) stop(`Recovery is not eligible: ${observation.reasons.join(", ")}.`);

  const fresh = await registry.pledge(manifest.invoiceKey, manifest.signers.lender);
  const freshEvidence = decodedPledgeEvidence(fresh.cbor, fresh.txId, script, parameters.protocol.coinsPerUtxoSize);
  const freshRegistryOutput = freshEvidence.outputs.find(output => output.registry);
  const expectedSigners = [manifest.signers.supplier, manifest.signers.lender];
  if (!freshRegistryOutput || BigInt(freshRegistryOutput.difference) < 0n ||
      freshEvidence.requiredSigners.length !== 2 ||
      freshEvidence.requiredSigners.some(key => !expectedSigners.includes(key)) ||
      new Set(freshEvidence.requiredSigners).size !== 2) {
    stop("The corrected replacement pledge failed output-min-ADA or signer verification.");
  }
  const planWithoutHash = {
    kind: "pledge-recovery", version: 1, status: "planned", network: "preprod",
    provider: process.env.CARDANO_PROVIDER, invoiceKey: manifest.invoiceKey, commitment: manifest.commitment,
    originalPledgeTxId: manifest.pledgeTxId, originalRegistryUtxoRef: manifest.availableUtxoRef,
    replacementTxId: fresh.txId, replacementCbor: fresh.cbor, replacementRequiredSigners: fresh.requiredSigners,
    validatorHash: script.policyId, blueprintSha256: checksum, scriptAddress: script.address,
    signerHashes: { supplier: manifest.signers.supplier, lender: manifest.signers.lender },
    minAdaEvidence: { actual: oldRegistryOutput.actualLovelace, required: oldRegistryOutput.minimumLovelace,
      shortfall: shortfall.toString() }, mempoolStatus: "unsupported", createdAt: new Date().toISOString(),
  };
  const plan = { ...planWithoutHash, planHash: recoveryPlanHash(planWithoutHash) };
  await writeRecoveryPlan(configuredPlan, plan);
  console.log(JSON.stringify({ mode: "plan-only", network: "preprod", provider: process.env.CARDANO_PROVIDER,
    manifest: manifestFile, plan: configuredPlan, planHash: plan.planHash, eligibility: observation,
    original: { txId: manifest.pledgeTxId, registryUtxoRef: manifest.availableUtxoRef,
      indexed: Boolean(originalTx || recordedIo), inputAvailability: availability,
      minAda: plan.minAdaEvidence, evaluator: Array.isArray(originalEvaluation) ? "returned" : "unavailable" },
    replacement: { txId: fresh.txId, outputMinAda: freshRegistryOutput.minimumLovelace,
      outputDifference: freshRegistryOutput.difference, requiredSigners: freshEvidence.requiredSigners },
    note: "Unsigned replacement plan only. No wallet credentials were read; no transaction was signed or submitted." }, null, 2));
}

async function verifyPledge() {
  if (process.argv.length > 3) stop("Usage: live.mjs verify-pledge");
  requirePreprod(false);
  if (process.env.CARDANO_LIVE_TEST === "true") stop("CARDANO_LIVE_TEST must remain false for read-only pledge verification.");
  const configuredManifest = process.env.CARDANO_SMOKE_MANIFEST;
  const configuredPlan = process.env.CARDANO_RECOVERY_PLAN;
  if (!configuredManifest || !configuredPlan) stop("CARDANO_SMOKE_MANIFEST and CARDANO_RECOVERY_PLAN are required.");
  const manifestFile = path.resolve(configuredManifest);
  const planFile = path.resolve(configuredPlan);
  if (!manifestFile.startsWith(RUN_DIR + path.sep) || !planFile.startsWith(RUN_DIR + path.sep)) {
    stop("Smoke manifests and recovery plans must remain inside .cardano-wallets/runs.");
  }
  const journalFile = `${planFile}.journal.json`;
  if (!await exists(journalFile)) stop("The recovery execution journal is required for pledge verification.");
  const [manifest, plan, journal] = await Promise.all([
    readFile(manifestFile, "utf8").then(JSON.parse), readFile(planFile, "utf8").then(JSON.parse),
    readFile(journalFile, "utf8").then(JSON.parse),
  ]);
  const { script, checksum } = await blueprintIdentity();
  validateSmokeManifest(manifest, script, checksum);
  if (plan.kind !== "pledge-recovery" || plan.version !== 1 || plan.network !== "preprod" ||
      plan.provider !== process.env.CARDANO_PROVIDER || plan.validatorHash !== script.policyId ||
      plan.blueprintSha256 !== checksum || plan.scriptAddress !== script.address ||
      plan.planHash !== recoveryPlanHash(plan)) {
    stop("The recovery plan identity or hash is invalid.");
  }
  const recoveryEvidence = verifyConfirmedRecoveryEvidence(plan, journal, {
    invoiceKey: manifest.invoiceKey, pledgeTxId: manifest.pledgeTxId, availableUtxoRef: manifest.availableUtxoRef,
  });
  if (!recoveryEvidence.valid) stop(`Recovery evidence is inconsistent: ${recoveryEvidence.reasons.join(", ")}.`);
  const provider = providerFromEnvironment(process.env);
  const registry = createRegistry(script, provider);
  const [parameters, registrationTx, pledgeTx] = await Promise.all([
    provider.parameters(), provider.fetchTransaction?.(manifest.registrationTxId),
    provider.fetchTransaction?.(plan.replacementTxId),
  ]);
  if (!registrationTx?.validContract || !pledgeTx?.validContract) {
    stop("Confirmed registration and replacement pledge must both be indexed with valid_contract=true.");
  }
  const entry = await registry.getEntry(plan.invoiceKey);
  if (!entry || entry.state !== "Pledged" || entry.invoiceKey !== plan.invoiceKey ||
      entry.supplier !== manifest.signers.supplier || entry.buyer !== manifest.signers.buyer ||
      entry.lender !== manifest.signers.lender || entry.commitment !== manifest.commitment ||
      entry.utxoRef !== journal.pledgedUtxoRef) {
    stop("The current authenticated registry state is not the confirmed Pledged replacement.");
  }
  const currentRef = /^(\S+)#(\d+)$/.exec(entry.utxoRef);
  if (!currentRef) stop("The current Pledged UTxO reference is malformed.");
  const currentRows = await provider.fetchUTxOs(currentRef[1], Number(currentRef[2]));
  if (currentRows.length !== 1) stop("The current Pledged UTxO could not be resolved uniquely.");
  const current = currentRows[0];
  const registryAssets = current.output.amount.filter(asset => asset.unit.startsWith(script.policyId));
  if (current.output.address !== script.address || registryAssets.length !== 1 ||
      registryAssets[0].unit !== script.policyId + plan.invoiceKey || registryAssets[0].quantity !== "1" ||
      !current.output.plutusData) {
    stop("The current Pledged output failed validator-address, datum or token authentication.");
  }
  let minimumLovelace;
  try {
    minimumLovelace = BigInt(getOutputMinLovelace({ address: current.output.address,
      amount: current.output.amount, datum: { type: "Inline", data: { content: current.output.plutusData, type: "CBOR" } },
    }, parameters.protocol.coinsPerUtxoSize));
  } catch { stop("The current Pledged output minimum-ADA calculation failed."); }
  const actualLovelace = BigInt(current.output.amount.find(asset => asset.unit === "lovelace")?.quantity ?? "0");
  if (actualLovelace < minimumLovelace) stop("The current Pledged output is below the current minimum ADA.");

  let secondEvaluation;
  const verificationProvider = { ...provider, evaluate: async (cbor, inputs) => {
    cbor = balancePledgeEvaluation(cbor, inputs, parameters, script);
    const call = { cbor, inputs };
    secondEvaluation = call;
    try { call.result = await provider.evaluate(cbor, inputs); return call.result; }
    catch (error) { call.error = error; throw error; }
  } };
  const secondRegistry = createRegistry(script, verificationProvider);
  let secondError;
  try { await secondRegistry.pledge(plan.invoiceKey, plan.signerHashes.lender); }
  catch (error) { secondError = error; }
  if (!secondError || !secondEvaluation?.cbor) {
    stop("CRITICAL: the second pledge did not reach genuine transaction evaluation or unexpectedly succeeded.");
  }
  const secondTxId = resolveTxHash(secondEvaluation.cbor);
  const secondEvidence = decodedPledgeEvidence(secondEvaluation.cbor, secondTxId, script,
    parameters.protocol.coinsPerUtxoSize);
  const evidenceResult = verifyGenuineSecondPledgeEvidence({
    errorCode: secondEvaluation.error?.code ?? "unknown", structured: secondEvaluation.error?.evidence,
    evaluator: provider.evaluatorName, capturedEvaluation: true, currentUtxoRef: entry.utxoRef,
    evaluatedInputRefs: secondEvidence.inputs,
    redeemers: Array.isArray(secondEvidence.redeemers) ? secondEvidence.redeemers.map(item => ({ purpose: item.purpose, index: item.index })) : [],
  });
  // Resolve current availability by address: fetchUTxOs alone returns historical outputs.
  const availableInputs = [];
  for (const address of new Set(secondEvaluation.inputs.map(input => input.output.address))) {
    availableInputs.push(...await provider.fetchAddressUTxOs(address));
  }
  const context = verifyPledgeContext(secondEvaluation.cbor, script, current, availableInputs, parameters,
    secondEvaluation.error?.evidence?.failures?.[0]?.index ?? -1);
  const unchanged = await registry.getEntry(plan.invoiceKey);
  if (!unchanged || JSON.stringify(unchanged) !== JSON.stringify(entry)) {
    stop("The authenticated Pledged state changed after read-only second-pledge evaluation.");
  }
  const events = await registry.listEvents();
  const historical = verifyHistoricalPledgeEvents(events, plan.invoiceKey, manifest.registrationTxId,
    plan.replacementTxId, plan.originalPledgeTxId, secondTxId, registrationTx.slot);
  if (!historical.valid) stop(`Historical registry evidence is inconsistent: ${historical.reasons.join(", ")}.`);
  if (historical.invoiceEvents.find(event => event.kind === "pledged")?.slot !== pledgeTx.slot)
    stop("Historical pledge slot differs from confirmed transaction.");
  const cursorEvents = (await registry.listEvents(registrationTx.slot)).filter(event => event.invoiceKey === plan.invoiceKey);
  if (cursorEvents.length !== 1 || cursorEvents[0].kind !== "pledged" || cursorEvents[0].txId !== plan.replacementTxId) {
    stop("Exclusive registration-slot event cursor did not return exactly the confirmed pledge event.");
  }
  console.log(JSON.stringify({ mode: "read-only", network: "preprod", provider: process.env.CARDANO_PROVIDER,
    evaluator: provider.evaluatorName, manifest: manifestFile, recoveryPlan: planFile, recoveryJournal: journalFile,
    recoveryPlanHash: plan.planHash, registration: { txId: registrationTx.txHash, slot: registrationTx.slot, valid: registrationTx.validContract },
    pledge: { txId: pledgeTx.txHash, slot: pledgeTx.slot, valid: pledgeTx.validContract, utxoRef: entry.utxoRef },
    registry: { state: entry.state, invoiceKey: entry.invoiceKey, supplier: entry.supplier, buyer: entry.buyer,
      lender: entry.lender, commitment: entry.commitment, tokenQuantity: registryAssets[0].quantity,
      actualLovelace: actualLovelace.toString(), minimumLovelace: minimumLovelace.toString() },
    secondPledge: { txId: secondTxId, status: evidenceResult.valid ? "structured-phase-2-validator-rejection" : "inconclusive",
      category: evidenceResult.category, providerErrorCode: secondError.code,
      structured: secondEvaluation.error?.evidence, failedConditions: evidenceResult.reasons,
      originalExceptionPreserved: secondEvaluation.error === secondError,
      transactionContext: context,
      acceptance: pledgeAcceptance(evidenceResult.valid, context.valid, true, historical.valid),
      evidenceBasis: "Reviewed Available-only Pledge branch and controlled offline Scalus comparison",
      specificTransitionRejection: evidenceResult.valid && context.valid
        ? "established by live rejection, verified context, reviewed Available-only rule and controlled offline comparison"
        : "inconclusive",
      exactRuntimePredicate: "not directly observed; generic validation error and empty traces do not identify a predicate",
      registryStateUnchanged: true,
      providerDetail: secondError.detail ?? "unavailable", redeemers: secondEvidence.redeemers },
    events: historical.invoiceEvents.map(event => ({ kind: event.kind, txId: event.txId, slot: event.slot, state: event.entry.state })),
    exclusiveCursor: cursorEvents.map(event => ({ kind: event.kind, txId: event.txId, slot: event.slot })),
    note: "Read-only verification. No signing, submission, funding, manifest or journal modification occurred." }, null, 2));
  if (!evidenceResult.valid) stop(`Second-pledge evidence failed: ${evidenceResult.reasons.join(", ")}.`);
  if (!pledgeAcceptance(evidenceResult.valid, context.valid, true, historical.valid))
    stop(`Security acceptance incomplete: ${context.failedConditions.join(", ")}.`);
}

async function writeManifest(file, manifest) {
  await mkdir(RUN_DIR, { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
}

function validateSmokeManifest(manifest, script, checksum, signers) {
  if (!manifest || manifest.network !== "preprod" || manifest.provider !== process.env.CARDANO_PROVIDER ||
      manifest.validatorHash !== script.policyId || manifest.blueprintSha256 !== checksum ||
      manifest.scriptAddress !== script.address || typeof manifest.invoiceKey !== "string" ||
      typeof manifest.commitment !== "string") {
    stop("The smoke manifest does not match the configured Preprod provider, reviewed blueprint or script address.");
  }
  if (!manifest.signers || Object.values(manifest.signers).some(keyHash => typeof keyHash !== "string" || !/^[0-9a-f]{56}$/.test(keyHash))) {
    stop("The smoke manifest signer identities do not match the configured demo wallets.");
  }
  if (signers) {
    const expected = { buyer: signers.buyer.keyHash, supplier: signers.supplier.keyHash, lender: signers.lender.keyHash };
    if (Object.entries(expected).some(([role, keyHash]) => manifest.signers[role] !== keyHash)) {
      stop("The smoke manifest signer identities do not match the configured demo wallets.");
    }
  }
}

function recordAttempt(manifest, stage, error, txId) {
  const history = Array.isArray(manifest.attemptHistory) ? manifest.attemptHistory : [];
  history.push({ stage, at: new Date().toISOString(), ...(txId ? { txId } : {}),
    code: error?.code ?? "tool-error", message: error?.message ?? "Unknown live-test failure" });
  manifest.attemptHistory = history.slice(-20);
}

function distributionManifest(plan, providerName, addresses) {
  return {
    kind: "distribution", network: "preprod", provider: providerName,
    addresses, status: "planned", createdAt: new Date().toISOString(),
    tx: { cbor: plan.cbor, txId: plan.txId, requiredSigners: plan.requiredSigners },
    fee: plan.fee.toString(), buyerChange: plan.buyerChange.toString(),
    selectedInputs: plan.selectedInputs,
    outputs: plan.outputs.map(output => ({ ...output, lovelace: output.lovelace.toString() })),
  };
}

function distributionPlanFromManifest(manifest) {
  if (!manifest || manifest.kind !== "distribution" || manifest.network !== "preprod" ||
      !manifest.tx || typeof manifest.tx.cbor !== "string" || typeof manifest.tx.txId !== "string" ||
      !Array.isArray(manifest.tx.requiredSigners)) stop("The distribution manifest is malformed.");
  return { cbor: manifest.tx.cbor, txId: manifest.tx.txId, requiredSigners: manifest.tx.requiredSigners };
}

function distributionArgs() {
  const args = process.argv.slice(3);
  let execute = false;
  let resume;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--execute") execute = true;
    else if (args[index] === "--resume" && args[index + 1]) resume = args[++index];
    else stop("Usage: wallet:distribute [-- --execute] [--resume <manifest>]");
  }
  return { execute, resume };
}

async function existingDistributionManifests() {
  try {
    const files = (await readdir(RUN_DIR)).filter(file => file.endsWith(".json"));
    const manifests = [];
    for (const file of files) {
      try {
        const manifest = JSON.parse(await readFile(path.join(RUN_DIR, file), "utf8"));
        if (manifest?.kind === "distribution") manifests.push({ file: path.join(RUN_DIR, file), manifest });
      } catch { /* Ignore unrelated or incomplete local manifests. */ }
    }
    return manifests;
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function verifyDistribution(provider, signers, script, manifest) {
  const io = await provider.fetchTransactionIO?.(manifest.tx.txId);
  if (!io) stop("The confirmed distribution transaction has no indexed outputs yet.");
  for (const expected of manifest.outputs) {
    const found = io.outputs.find(output => output.output.address === expected.address &&
      output.output.amount.length === 1 && output.output.amount[0].unit === "lovelace" &&
      output.output.amount[0].quantity === expected.lovelace);
    if (!found) stop(`Confirmed distribution is missing the ${expected.role} output.`);
  }
  const { wallets } = await readinessData(provider, signers, script);
  if (Object.values(wallets).some(wallet => !wallet.ready)) stop("The confirmed distribution did not make every wallet ready.");
  manifest.readiness = wallets;
}

async function distribute() {
  const { execute, resume } = distributionArgs();
  requirePreprod(execute);
  const mnemonics = await loadMnemonics();
  const signers = await signersFrom(mnemonics);
  const { script, checksum } = await blueprintIdentity();
  const provider = providerFromEnvironment(process.env);
  const addresses = { buyer: signers.buyer.address, buyerKeyHash: signers.buyer.keyHash,
    supplier: signers.supplier.address, lender: signers.lender.address };
  const prior = resume ? [] : await existingDistributionManifests();
  if (!resume && prior.some(item => JSON.stringify(item.manifest.addresses) === JSON.stringify(addresses) &&
      ["planned", "submitting", "submitted", "confirmed"].includes(item.manifest.status))) {
    stop("A previous distribution is pending; resume its manifest instead of creating another transfer.");
  }
  const ready = await readinessData(provider, signers, script);
  if (!resume && Object.values(ready.wallets).every(wallet => wallet.ready)) {
    console.log(JSON.stringify({ network: "preprod", provider: process.env.CARDANO_PROVIDER,
      status: "already-ready", wallets: ready.wallets }, null, 2));
    return;
  }
  let manifestFile;
  let manifest;
  if (resume) {
    manifestFile = path.resolve(resume);
    if (!manifestFile.startsWith(RUN_DIR + path.sep)) stop("Distribution manifests must remain inside .cardano-wallets/runs.");
    manifest = JSON.parse(await readFile(manifestFile, "utf8"));
    if (manifest.provider !== process.env.CARDANO_PROVIDER || JSON.stringify(manifest.addresses) !== JSON.stringify(addresses)) {
      stop("The distribution manifest does not match the configured provider or wallet identities.");
    }
  } else {
    const buyerUtxos = await provider.fetchAddressUTxOs(signers.buyer.address);
    const plan = await buildDistribution(ready.parameters, addresses, buyerUtxos);
    manifest = distributionManifest(plan, process.env.CARDANO_PROVIDER, addresses);
    manifest.validatorHash = script.policyId;
    manifest.blueprintSha256 = checksum;
    await mkdir(RUN_DIR, { recursive: true, mode: 0o700 });
    manifestFile = path.join(RUN_DIR, `distribution-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    await writeManifest(manifestFile, manifest);
  }
  console.log(JSON.stringify({ manifest: manifestFile, network: "preprod", provider: manifest.provider,
    status: manifest.status, txId: manifest.tx.txId, fee: manifest.fee, buyerChange: manifest.buyerChange,
    selectedInputs: manifest.selectedInputs, outputs: manifest.outputs,
    execution: execute ? "authorized" : "planning-only" }, null, 2));
  if (!execute) return;
  if (manifest.status === "planned") {
    manifest.status = "submitting";
    await writeManifest(manifestFile, manifest);
    try {
      const registry = createRegistry(script, provider);
      const tx = distributionPlanFromManifest(manifest);
      const witness = await signers.buyer.sign(tx);
      await registry.submit(tx, [witness]);
      manifest.status = "submitted";
      await writeManifest(manifestFile, manifest);
    } catch (error) {
      manifest.error = { code: error?.code ?? "submit-failed", message: error?.message ?? "Distribution submission failed." };
      await writeManifest(manifestFile, manifest);
      throw error;
    }
  }
  if (!["submitting", "submitted"].includes(manifest.status)) stop("The distribution manifest is not executable.");
  const registry = createRegistry(script, provider);
  const confirmation = await registry.awaitConfirmation(manifest.tx.txId, Number(process.env.CARDANO_CONFIRMATION_TIMEOUT_MS ?? "120000"));
  if (!confirmation.confirmed) stop("Distribution remains unconfirmed; resume the original manifest for reconciliation.");
  await verifyDistribution(provider, signers, script, manifest);
  manifest.confirmation = confirmation;
  manifest.status = "confirmed";
  await writeManifest(manifestFile, manifest);
  console.log(JSON.stringify({ manifest: manifestFile, network: "preprod", provider: manifest.provider,
    status: manifest.status, txId: manifest.tx.txId, confirmation, readiness: manifest.readiness }, null, 2));
}

async function confirmationOrStop(registry, txId, timeout) {
  const result = await registry.awaitConfirmation(txId, timeout);
  if (!result.confirmed) stop(`Transaction ${txId} remains unconfirmed; reconcile it before resuming.`);
  return result;
}

async function submitBuilt(registry, tx, required) {
  const witnesses = [];
  for (const keyHash of tx.requiredSigners) {
    const signer = required.find(candidate => candidate.keyHash === keyHash);
    if (!signer) stop(`No configured signer controls required key ${keyHash}.`);
    witnesses.push(await signer.sign(tx));
  }
  return registry.submit(tx, witnesses);
}

async function smoke() {
  requirePreprod(true);
  const timeout = Number(process.env.CARDANO_CONFIRMATION_TIMEOUT_MS ?? "120000");
  if (!Number.isSafeInteger(timeout) || timeout <= 0) stop("CARDANO_CONFIRMATION_TIMEOUT_MS must be a positive integer.");
  const mnemonics = await loadMnemonics();
  const signers = await signersFrom(mnemonics);
  const { script, checksum } = await blueprintIdentity();
  const provider = providerFromEnvironment(process.env);
  const ready = await readinessData(provider, signers, script);
  if (Object.values(ready.wallets).some(wallet => !wallet.ready)) {
    stop("Every wallet must pass wallet:readiness before the smoke test.");
  }
  const configuredManifest = process.env.CARDANO_SMOKE_MANIFEST;
  let manifestFile;
  let manifest;
  if (configuredManifest) {
    manifestFile = path.resolve(configuredManifest);
    if (!manifestFile.startsWith(RUN_DIR + path.sep)) stop("Smoke manifests must remain inside .cardano-wallets/runs.");
    manifest = JSON.parse(await readFile(manifestFile, "utf8"));
    if (manifest.provider !== process.env.CARDANO_PROVIDER) {
      stop("The smoke manifest provider does not match CARDANO_PROVIDER; do not switch providers during reconciliation.");
    }
  } else {
    await mkdir(RUN_DIR, { recursive: true, mode: 0o700 });
    manifestFile = path.join(RUN_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.json`);
    manifest = {
      network: "preprod", provider: process.env.CARDANO_PROVIDER,
      validatorHash: script.policyId, blueprintSha256: checksum,
      scriptAddress: script.address, invoiceKey: randomBytes(32).toString("hex"),
      commitment: randomBytes(32).toString("hex"),
      signers: Object.fromEntries(Object.entries(signers).map(([role, signer]) => [role, signer.keyHash])),
      status: "created", registrationStatus: "not-built", pledgeStatus: "not-built",
    };
    await writeManifest(manifestFile, manifest);
  }
  validateSmokeManifest(manifest, script, checksum, signers);
  let recovery = normalizeRecoveryState(manifest);
  const registry = createRegistry(script, provider);
  try {
    let entry = await registry.getEntry(manifest.invoiceKey);
    if (!manifest.registrationTxId && recovery.registrationStatus === "not-built") {
      if (entry) stop("The synthetic invoice key already exists; do not reuse this run manifest.");
      const tx = await registry.register({ invoiceKey: manifest.invoiceKey, commitment: manifest.commitment,
        supplier: signers.supplier.keyHash, buyer: signers.buyer.keyHash });
      Object.assign(manifest, { registrationTxId: tx.txId, registration: transactionMetrics(tx),
        registrationUnsigned: tx, registrationStatus: "built", status: "registration-built" });
      await writeManifest(manifestFile, manifest);
      recovery = normalizeRecoveryState(manifest);
    }
    if (recovery.registrationStatus === "built") {
      manifest.status = "registration-submitting";
      manifest.registrationStatus = "submitted";
      await writeManifest(manifestFile, manifest);
      await submitBuilt(registry, manifest.registrationUnsigned, [signers.buyer]);
      manifest.status = "registration-submitted";
      await writeManifest(manifestFile, manifest);
    }
    manifest.registrationConfirmation = await confirmationOrStop(registry, manifest.registrationTxId, timeout);
    entry = await registry.getEntry(manifest.invoiceKey);
    if (!entry || entry.state !== "Available" || entry.commitment !== manifest.commitment) stop("Confirmed registration state is inconsistent.");
    manifest.availableUtxoRef = entry.utxoRef;
    manifest.registrationStatus = "confirmed";
    if (!manifest.pledgeTxId) manifest.status = "registration-confirmed";
    await writeManifest(manifestFile, manifest);

    recovery = normalizeRecoveryState(manifest);
    if (!manifest.pledgeTxId && recovery.pledgeStatus === "not-built") {
      const tx = await registry.pledge(manifest.invoiceKey, signers.lender.keyHash);
      Object.assign(manifest, { pledgeTxId: tx.txId, pledge: transactionMetrics(tx),
        pledgeUnsigned: tx, pledgeStatus: "built", status: "pledge-built" });
      await writeManifest(manifestFile, manifest);
      recovery = normalizeRecoveryState(manifest);
    }
    const pledgeSubmission = canSubmitPledge(recovery);
    if (!pledgeSubmission.allowed && pledgeSubmission.reason === "pledge-submission-ambiguous") {
      // Reconcile the exact recorded pledge only. A missing confirmation is
      // never permission to build or submit a replacement transaction.
      manifest.pledgeConfirmation = await confirmationOrStop(registry, manifest.pledgeTxId, timeout);
      manifest.pledgeStatus = "confirmed";
    } else if (recovery.pledgeStatus === "built") {
      manifest.status = "pledge-submitting";
      manifest.pledgeStatus = "submitted";
      await writeManifest(manifestFile, manifest);
      await submitBuilt(registry, manifest.pledgeUnsigned, [signers.supplier, signers.lender]);
      manifest.status = "pledge-submitted";
      await writeManifest(manifestFile, manifest);
    }
    if (recovery.pledgeStatus === "confirmed") {
      // Confirmed pledges are idempotently reconciled and never submitted again.
      manifest.pledgeConfirmation ??= { confirmed: true, txId: manifest.pledgeTxId };
    } else if (manifest.pledgeStatus !== "confirmed") {
      manifest.pledgeConfirmation = await confirmationOrStop(registry, manifest.pledgeTxId, timeout);
      manifest.pledgeStatus = "confirmed";
    }
    entry = await registry.getEntry(manifest.invoiceKey);
    if (!entry || entry.state !== "Pledged" || entry.lender !== signers.lender.keyHash ||
        entry.commitment !== manifest.commitment) stop("Confirmed pledge state is inconsistent.");
    manifest.pledgedUtxoRef = entry.utxoRef;
    const events = (await registry.listEvents()).filter(event => event.invoiceKey === manifest.invoiceKey);
    if (!events.some(event => event.kind === "registered" && event.txId === manifest.registrationTxId) ||
        !events.some(event => event.kind === "pledged" && event.txId === manifest.pledgeTxId)) {
      stop("Confirmed registry events are incomplete.");
    }
    manifest.events = events;
    try {
      await registry.pledge(manifest.invoiceKey, signers.lender.keyHash);
      stop("Second pledge unexpectedly passed provider evaluation.");
    } catch (error) {
      if (error?.code !== "script-rejected") throw error;
      manifest.secondPledgeEvaluation = "script-rejected";
    }
    const unchanged = await registry.getEntry(manifest.invoiceKey);
    if (!unchanged || unchanged.utxoRef !== entry.utxoRef || unchanged.state !== "Pledged") {
      stop("The Pledged registry record changed after rejected evaluation.");
    }
    manifest.pledgeStatus = "confirmed";
    manifest.status = "passed";
    await writeManifest(manifestFile, manifest);
    console.log(JSON.stringify({ manifest: manifestFile, network: manifest.network,
      provider: manifest.provider,
      validatorHash: manifest.validatorHash, blueprintSha256: manifest.blueprintSha256,
      scriptAddress: manifest.scriptAddress, invoiceKey: manifest.invoiceKey, signers: manifest.signers,
      registration: manifest.registration, pledge: manifest.pledge,
      availableUtxoRef: manifest.availableUtxoRef, pledgedUtxoRef: manifest.pledgedUtxoRef,
      events: manifest.events, secondPledgeEvaluation: manifest.secondPledgeEvaluation,
      status: manifest.status }, null, 2));
  } catch (error) {
    manifest.status = /remains unconfirmed/.test(error?.message ?? "") ? "pending-reconciliation" : "failed";
    manifest.error = { code: error?.code ?? "tool-error", message: error?.message ?? "Unknown live-test failure" };
    recordAttempt(manifest, manifest.pledgeTxId && !manifest.pledgeConfirmation ? "pledge" : "registration", error,
      manifest.pledgeTxId && !manifest.pledgeConfirmation ? manifest.pledgeTxId : manifest.registrationTxId);
    await writeManifest(manifestFile, manifest);
    throw error;
  }
}


const commands = {
  lifecycle: () => runLifecycle({ RUN_DIR, requirePreprod, blueprintIdentity, loadMnemonics, signersFrom }),
  setup,
  readiness,
  "verify-provider": verifyProvider,
  "evaluate-provider": evaluateProvider,
  "diagnose-pledge": diagnosePledge,
  "recover-pledge": recoverPledge,
  "verify-pledge": verifyPledge,
  prepare,
  distribute,
  smoke,
};

const command = process.argv[2];

if (!Object.hasOwn(commands, command)) {
  stop("Usage: live.mjs <lifecycle|setup|readiness|verify-provider|evaluate-provider|diagnose-pledge|recover-pledge|verify-pledge|prepare|distribute|smoke>");
}

await commands[command]();

