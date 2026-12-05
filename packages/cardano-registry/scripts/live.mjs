import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { AppWallet, MeshTxBuilder, cst, getOutputMinLovelace, resolveTxHash } from "@meshsdk/core";
import { createDemoSigner } from "../dist/index.js";
import { loadBlueprint } from "../dist/blueprint.js";
import { encodeDatum } from "../dist/encoding.js";
import { providerFromEnvironment } from "../dist/provider.js";
import { createRegistry } from "../dist/registry.js";
import { buildDistribution } from "../dist/distribution.js";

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

async function writeManifest(file, manifest) {
  await mkdir(RUN_DIR, { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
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
      status: "created",
    };
    await writeManifest(manifestFile, manifest);
  }
  const registry = createRegistry(script, provider);
  try {
    let entry = await registry.getEntry(manifest.invoiceKey);
    if (!manifest.registrationTxId) {
      if (entry) stop("The synthetic invoice key already exists; do not reuse this run manifest.");
      const tx = await registry.register({ invoiceKey: manifest.invoiceKey, commitment: manifest.commitment,
        supplier: signers.supplier.keyHash, buyer: signers.buyer.keyHash });
      Object.assign(manifest, { registrationTxId: tx.txId, registration: transactionMetrics(tx),
        registrationUnsigned: tx, status: "registration-built" });
      await writeManifest(manifestFile, manifest);
    }
    if (manifest.status === "registration-built") {
      manifest.status = "registration-submitting";
      await writeManifest(manifestFile, manifest);
      await submitBuilt(registry, manifest.registrationUnsigned, [signers.buyer]);
      manifest.status = "registration-submitted";
      await writeManifest(manifestFile, manifest);
    }
    manifest.registrationConfirmation = await confirmationOrStop(registry, manifest.registrationTxId, timeout);
    entry = await registry.getEntry(manifest.invoiceKey);
    if (!entry || entry.state !== "Available" || entry.commitment !== manifest.commitment) stop("Confirmed registration state is inconsistent.");
    manifest.availableUtxoRef = entry.utxoRef;
    manifest.status = "registration-confirmed";
    await writeManifest(manifestFile, manifest);

    if (!manifest.pledgeTxId) {
      const tx = await registry.pledge(manifest.invoiceKey, signers.lender.keyHash);
      Object.assign(manifest, { pledgeTxId: tx.txId, pledge: transactionMetrics(tx),
        pledgeUnsigned: tx, status: "pledge-built" });
      await writeManifest(manifestFile, manifest);
    }
    if (manifest.status === "pledge-built") {
      manifest.status = "pledge-submitting";
      await writeManifest(manifestFile, manifest);
      await submitBuilt(registry, manifest.pledgeUnsigned, [signers.supplier, signers.lender]);
      manifest.status = "pledge-submitted";
      await writeManifest(manifestFile, manifest);
    }
    manifest.pledgeConfirmation = await confirmationOrStop(registry, manifest.pledgeTxId, timeout);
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
    await writeManifest(manifestFile, manifest);
    throw error;
  }
}


const commands = {
  setup,
  readiness,
  "verify-provider": verifyProvider,
  "evaluate-provider": evaluateProvider,
  prepare,
  distribute,
  smoke,
};

const command = process.argv[2];

if (!Object.hasOwn(commands, command)) {
  stop("Usage: live.mjs <setup|readiness|verify-provider|evaluate-provider|prepare|distribute|smoke>");
}

await commands[command]();

