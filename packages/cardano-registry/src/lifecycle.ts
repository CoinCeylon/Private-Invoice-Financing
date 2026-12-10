import { createHash, randomBytes } from "node:crypto";
import { open, link, rename, unlink, mkdir, readFile, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { cst, pubKeyAddress, serializeAddressObj, resolveTxHash } from "@meshsdk/core";
import type { UTxO } from "@meshsdk/core";
import type { CardanoRegistry, RegistryEntry, Signer, UnsignedTx } from "@invoice-veil/shared";
import type { RegistryScript } from "./blueprint.js";
import type { RegistryProvider, BuildParameters } from "./provider.js";
import { encodeDatum, encodeRegister, encodeSpend } from "./encoding.js";
import { decodeCstOutput } from "./ledgerDiagnostics.js";
import { authenticateRecord, utxoRef, valueFingerprint } from "./queries.js";
import { assembleSignedTransaction } from "./signing.js";

export const PROTECTED_INVOICE = "f70607ecc0528a38babd8b3fa90c1539313d0b075a026473fc1ae21fdce864af";
export type Operation = "register" | "amend" | "pledge" | "default" | "close" | "cancel";
type Status = "planned" | "intent" | "submitted" | "ambiguous" | "confirmed";
export interface LifecyclePlan {
  operation: Operation; tx: UnsignedTx; predecessor: RegistryEntry | null;
  parametersHash: string; planHash: string; status: Status; slot?: number;
  history: { status: Status; at: string }[];
}
export interface LifecycleRun {
  kind: "lifecycle"; version: 1; runId: string; network: "preprod"; provider: string;
  validatorHash: string; blueprintSha256: string; scriptAddress: string;
  invoiceKey: string; originalCommitment: string; updatedCommitment: string;
  signers: { buyer: string; supplier: string; lender: string };
  expected: { state: "Available" | "Pledged" | "Defaulted" | "Closed" | "Cancelled"; version: number; utxoRef: string | null };
  operations: Partial<Record<Operation, LifecyclePlan>>;
  superseded: LifecyclePlan[];
  verification: Partial<Record<Operation, { slot: number; utxoRef: string; events: string[] }>>;
}
function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item)).join(",") + "}";
  return JSON.stringify(value);
}
export const lifecycleHash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
export function planHash(run: LifecycleRun, plan: LifecyclePlan): string {
  return lifecycleHash({ runId: run.runId, network: run.network, provider: run.provider,
    validatorHash: run.validatorHash, blueprintSha256: run.blueprintSha256, scriptAddress: run.scriptAddress,
    invoiceKey: run.invoiceKey, originalCommitment: run.originalCommitment, updatedCommitment: run.updatedCommitment,
    signers: run.signers, operation: plan.operation, tx: plan.tx, predecessor: plan.predecessor,
    parametersHash: plan.parametersHash });
}
export function validateRun(run: LifecycleRun, script: RegistryScript, checksum: string, provider: string) {
  requireThat(run?.kind === "lifecycle" && run.version === 1 && run.network === "preprod" &&
    run.provider === provider && run.validatorHash === script.policyId && run.scriptAddress === script.address &&
    run.blueprintSha256 === checksum, "Lifecycle identity mismatch.");
  requireThat(/^[0-9a-f]{32}$/.test(run.runId) && /^[0-9a-f]{64}$/.test(run.invoiceKey) &&
    run.invoiceKey !== PROTECTED_INVOICE, "Invalid or protected lifecycle invoice.");
  requireThat([run.originalCommitment, run.updatedCommitment].every(value => /^[0-9a-f]{64}$/.test(value)) &&
    run.originalCommitment !== run.updatedCommitment, "Distinct synthetic commitments required.");
  requireThat(run.signers && ["buyer", "supplier", "lender"].every(role =>
    /^[0-9a-f]{56}$/.test(run.signers[role as keyof typeof run.signers])) &&
    new Set(Object.values(run.signers)).size === 3, "Invalid public signer identities.");
  for (const [operation, plan] of Object.entries(run.operations)) {
    requireThat(["register", "amend", "pledge", "default", "close", "cancel"].includes(operation) && plan.operation === operation &&
      plan.planHash === planHash(run, plan) && resolveTxHash(plan.tx.cbor) === plan.tx.txId,
    "Lifecycle plan integrity failure.");
  }
}
export function newLifecycle(script: RegistryScript, checksum: string, provider: string,
  signers: LifecycleRun["signers"]): LifecycleRun {
  return { kind: "lifecycle", version: 1, runId: randomBytes(16).toString("hex"), network: "preprod",
    provider, validatorHash: script.policyId, blueprintSha256: checksum, scriptAddress: script.address,
    invoiceKey: randomBytes(32).toString("hex"), originalCommitment: randomBytes(32).toString("hex"),
    updatedCommitment: randomBytes(32).toString("hex"), signers,
    expected: { state: "Available", version: 0, utxoRef: null }, operations: {}, superseded: [], verification: {} };
}
export function lifecycleDatum(run: LifecycleRun, operation: Operation) {
  return { invoiceKey: run.invoiceKey, commitment: operation === "register" || (operation !== "amend" && !run.operations.amend) ? run.originalCommitment : run.updatedCommitment,
    buyer: run.signers.buyer, supplier: run.signers.supplier,
    lender: operation === "pledge" || operation === "default" || operation === "close" ? run.signers.lender : null,
    state: operation === "pledge" ? "Pledged" as const : operation === "default" ? "Defaulted" as const : operation === "close" ? "Closed" as const : operation === "cancel" ? "Cancelled" as const : "Available" as const,
    version: operation === "register" ? 0 : operation === "amend" || run.operations.amend?.status === "confirmed" ? 1 : 0 };
}

/** A single lock protects all mutations/submission for a run. Crashed locks require operator review. */
export async function withLifecycleLock<T>(file: string, action: () => Promise<T>): Promise<T> {
  const lock = await open(file + ".lock", "wx", 0o600);
  try { return await action(); } finally { await lock.close(); await unlink(file + ".lock"); }
}
export async function atomicLifecycleWrite(file: string, value: LifecycleRun, create = false) {
  const temporary = file + "." + randomBytes(8).toString("hex") + ".tmp";
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value, null, 2) + "\n"); await handle.sync();
  } finally { await handle.close(); }
  try {
    if (create) { await link(temporary, file); await unlink(temporary); }
    else await rename(temporary, file);
    const directory = await open(path.dirname(file), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) { await unlink(temporary).catch(() => undefined); throw error; }
}
export async function lifecycleFile(directory: string, configured?: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const root = await realpath(directory);
  const file = configured ? path.resolve(configured) : path.join(root, "lifecycle-" + randomBytes(16).toString("hex") + ".json");
  requireThat(path.dirname(file) === root && path.basename(file).startsWith("lifecycle-") && file.endsWith(".json"),
    "Use a lifecycle-*.json file directly inside the runs directory.");
  const stats = await lstat(file).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  requireThat(!stats || stats.isFile() && !stats.isSymbolicLink(), "Lifecycle file must be a regular file.");
  return file;
}
export async function readLifecycle(file: string): Promise<LifecycleRun> { return JSON.parse(await readFile(file, "utf8")); }

/** Resolve exact inputs through current address UTxOs, not merely historical transaction outputs. */
export async function lifecycleInputs(provider: RegistryProvider, tx: UnsignedTx): Promise<UTxO[]> {
  const body = cst.deserializeTx(tx.cbor).body().toCore();
  const refs = [...body.inputs, ...(body.collaterals ?? [])];
  const result: UTxO[] = [];
  const addresses = new Map<string, UTxO[]>();
  for (const ref of refs) {
    const historical = (await provider.fetchUTxOs(String(ref.txId), ref.index))
      .filter(input => input.input.txHash === ref.txId && input.input.outputIndex === ref.index);
    requireThat(historical.length === 1, "Input cannot be resolved uniquely.");
    const output = historical[0];
    if (!addresses.has(output.output.address)) addresses.set(output.output.address, await provider.fetchAddressUTxOs(output.output.address));
    const current = addresses.get(output.output.address)!.filter(input => utxoRef(input) === utxoRef(output));
    requireThat(current.length === 1 && valueFingerprint(current[0]) === valueFingerprint(output), "Input is stale or inconsistent.");
    result.push(current[0]);
  }
  return result;
}

export function validateLifecycleTx(run: LifecycleRun, plan: LifecyclePlan, script: RegistryScript,
  inputs: UTxO[], parameters: BuildParameters) {
  requireThat(run.invoiceKey !== PROTECTED_INVOICE, "Protected invoice.");
  const tx = cst.deserializeTx(plan.tx.cbor), body = tx.body().toCore(), witness = tx.witnessSet();
  requireThat(resolveTxHash(plan.tx.cbor) === plan.tx.txId, "Transaction body changed.");
  const datum = lifecycleDatum(run, plan.operation);
  const outputs = tx.body().outputs().map(output => decodeCstOutput(output, parameters.protocol.coinsPerUtxoSize));
  const successor = outputs.filter(output => output.address === script.address);
  const expectedSigners = plan.operation === "register" ? [run.signers.buyer] :
    plan.operation === "amend" ? [run.signers.buyer, run.signers.supplier] :
    plan.operation === "pledge" ? [run.signers.supplier, run.signers.lender] :
    plan.operation === "cancel" ? [run.signers.buyer, run.signers.supplier] : [run.signers.lender];
  requireThat(canonical([...plan.tx.requiredSigners].sort()) === canonical([...expectedSigners].sort()) &&
    canonical([...(body.requiredExtraSignatures ?? [])].sort()) === canonical([...expectedSigners].sort()), "Required signers mismatch.");
  requireThat(successor.length === 1 && successor[0].inlineDatum === encodeDatum(datum), "Successor datum mismatch.");
  requireThat(outputs.every(output => BigInt(output.difference) >= 0n), "Output below minimum ADA.");
  const unit = script.policyId + run.invoiceKey;
  const registryTokens = outputs.flatMap(output => output.assets).filter(asset => asset.unit.startsWith(script.policyId));
  requireThat(registryTokens.length === 1 && registryTokens[0].unit === unit && registryTokens[0].quantity === "1",
    "Registry token preservation failed.");
  const scripts = witness.plutusV3Scripts()?.values() ?? [];
  requireThat(scripts.length === 1 && String(scripts[0].hash()) === script.policyId &&
    !witness.nativeScripts() && !witness.plutusV1Scripts() && !witness.plutusV2Scripts(), "Validator mismatch.");
  requireThat(!body.referenceInputs?.length && !body.certificates?.length && !body.withdrawals?.length &&
    !body.proposalProcedures?.length && !body.votingProcedures?.length && !body.donation &&
    !body.update && body.treasuryValue === undefined && body.validityInterval === undefined &&
    !body.collateralReturn && body.totalCollateral === undefined, "Unsupported lifecycle transaction context.");
  const byRef = new Map(inputs.map(input => [utxoRef(input), input]));
  const refs = body.inputs.map(input => `${input.txId}#${input.index}`);
  requireThat(new Set(refs).size === refs.length, "Duplicate inputs.");
  const consumed = refs.map(ref => byRef.get(ref));
  requireThat(consumed.every(Boolean), "Missing input evidence.");
  const fundingRole = plan.operation === "pledge" ? run.signers.supplier : plan.operation === "default" || plan.operation === "close" ? run.signers.lender : run.signers.buyer;
  const fundingAddress = serializeAddressObj(pubKeyAddress(fundingRole), 0);
  const registryInputs = consumed.filter(input => input!.output.address === script.address);
  const redeemers = witness.redeemers()?.values() ?? [];
  requireThat(redeemers.length === 1, "Unexpected redeemers.");
  const redeemer = redeemers[0];
  if (plan.operation === "register") {
    requireThat(registryInputs.length === 0 && body.mint?.size === 1 && body.mint.get(unit as never) === 1n &&
      redeemer.tag() === 1 && redeemer.index() === 0n && redeemer.data().toCbor() === encodeRegister(datum),
    "Registration mint/redeemer mismatch.");
  } else {
    requireThat(registryInputs.length === 1 && plan.predecessor && utxoRef(registryInputs[0]!) === plan.predecessor.utxoRef,
      "Amendment predecessor mismatch.");
    const record = authenticateRecord(script, registryInputs[0]!);
    const predecessorOperation = plan.operation === "amend" ? "register" : plan.operation === "pledge" || plan.operation === "cancel" ? (plan.predecessor?.version === 1 ? "amend" : "register") : plan.operation === "default" ? "pledge" : plan.predecessor?.state === "Defaulted" ? "default" : "pledge";
    requireThat(record && encodeDatum(record.datum) === encodeDatum(lifecycleDatum(run, predecessorOperation)) &&
      !body.mint?.size && redeemer.tag() === 0 &&
      refs[Number(redeemer.index())] === plan.predecessor.utxoRef &&
      redeemer.data().toCbor() === encodeSpend(plan.operation === "default" ? "markDefaulted" : plan.operation,
        plan.operation === "amend" ? run.updatedCommitment : plan.operation === "pledge" ? run.signers.lender : undefined),
      "Lifecycle spending redeemer/predecessor mismatch.");
    for (const asset of registryInputs[0]!.output.amount.filter(asset => asset.unit !== "lovelace"))
      requireThat(successor[0].assets.some(next => next.unit === asset.unit && next.quantity === asset.quantity), "Registry asset lost.");
  }
  for (const input of consumed) {
    if (input!.output.address === script.address) continue;
    requireThat(input!.output.address === fundingAddress && !input!.output.plutusData &&
      !input!.output.scriptRef && !input!.output.scriptHash, "Unauthorized funding input.");
  }
  const collateral = (body.collaterals ?? []).map(input => byRef.get(`${input.txId}#${input.index}`));
  requireThat(collateral.length > 0 && collateral.length <= parameters.protocol.maxCollateralInputs &&
    collateral.every(input => input && !refs.includes(utxoRef(input)) && input.output.address === fundingAddress &&
      input.output.amount.length === 1 && input.output.amount[0].unit === "lovelace" &&
      !input.output.plutusData && !input.output.scriptRef && !input.output.scriptHash) &&
    new Set(collateral.map(input => utxoRef(input!))).size === collateral.length, "Invalid collateral.");
  requireThat(collateral.reduce((sum, input) => sum + BigInt(input!.output.amount[0].quantity), 0n) * 100n >=
    body.fee * BigInt(parameters.protocol.collateralPercent), "Insufficient collateral.");
  const value = new Map<string, bigint>();
  const add = (unit: string, quantity: bigint) => value.set(unit, (value.get(unit) ?? 0n) + quantity);
  consumed.forEach(input => input!.output.amount.forEach(asset => add(asset.unit, BigInt(asset.quantity))));
  for (const [unit, quantity] of body.mint ?? []) add(unit, quantity);
  outputs.forEach(output => output.assets.forEach(asset => add(asset.unit, -BigInt(asset.quantity))));
  add("lovelace", -body.fee);
  requireThat([...value.values()].every(quantity => quantity === 0n), "Value is not conserved.");
  const p = parameters.protocol;
  const units = redeemer.exUnits();
  const feeFloor = BigInt(p.minFeeA * (plan.tx.cbor.length / 2) + p.minFeeB +
    Math.ceil(Number(units.mem()) * p.priceMem + Number(units.steps()) * p.priceStep));
  requireThat(body.fee >= feeFloor && plan.tx.cbor.length / 2 <= p.maxTxSize &&
    units.mem() <= BigInt(p.maxTxExMem) && units.steps() <= BigInt(p.maxTxExSteps), "Fee/size/budget limits failed.");
  return { txId: plan.tx.txId, fee: body.fee.toString(), size: plan.tx.cbor.length / 2,
    minimumAda: successor[0].minimumLovelace, outputIndex: outputs.indexOf(successor[0]),
    finalSignedFee: "verified by existing witness assembly during explicit execution" };
}

export interface LifecycleContext {
  script: RegistryScript; checksum: string; providerName: string; provider: RegistryProvider; registry: CardanoRegistry;
}

/** Bounded unsigned signer probes. No lifecycle plan is installed or approved. */
export async function securityCheck(context: LifecycleContext, run: LifecycleRun) {
  validateRun(run, context.script, context.checksum, context.providerName);
  requireThat(context.provider.evaluatorName === "ogmios", "Security checks require the Ogmios evaluator.");
  const before = await context.registry.getEntry(run.invoiceKey);
  requireThat(before?.state === "Pledged" && run.verification.pledge?.utxoRef === before.utxoRef &&
    encodeDatum(before) === encodeDatum(lifecycleDatum(run, "pledge")), "Expected confirmed authenticated Pledged predecessor.");
  const results = [];
  for (const operation of ["default", "close"] as const) {
    const tx = operation === "default" ? await context.registry.markDefaulted(run.invoiceKey) : await context.registry.close(run.invoiceKey);
    const parameters = await context.provider.parameters();
    const inputs = await lifecycleInputs(context.provider, tx);
    const plan: LifecyclePlan = { operation, tx, predecessor: before, parametersHash: lifecycleHash(parameters),
      planHash: "", status: "planned", history: [] };
    validateLifecycleTx(run, plan, context.script, inputs, parameters);
    await context.provider.evaluate(tx.cbor, inputs);
    const control = cst.deserializeTx(tx.cbor).toCore();
    const candidate = cst.Transaction.fromCore({ ...control, body: { ...control.body,
      requiredExtraSignatures: [run.signers.buyer as never] } }).toCbor();
    const decoded = cst.deserializeTx(candidate).toCore();
    requireThat(cst.Transaction.fromCore({ ...decoded, body: { ...decoded.body,
      requiredExtraSignatures: control.body.requiredExtraSignatures } }).toCbor() === tx.cbor &&
      candidate.length === tx.cbor.length && run.signers.buyer !== before.lender,
      "Unauthorized candidate changed more than signer context.");
    let rejected = false;
    try { await context.provider.evaluate(candidate, inputs); }
    catch (error) {
      if ((error as { code?: string }).code !== "script-rejected") throw error;
      rejected = true;
    }
    requireThat(rejected, "Security acceptance FAILED: unauthorized candidate evaluated successfully.");
    const after = await context.registry.getEntry(run.invoiceKey);
    requireThat(canonical(after) === canonical(before), "Registry state changed during security evaluation.");
    results.push({ caseId: `${operation}-unrelated-lender`, operation, sourceState: before.state,
      successorState: operation === "default" ? "Defaulted" : "Closed", predecessor: before.utxoRef,
      expectedSigners: tx.requiredSigners, actualSigners: [run.signers.buyer], controlTxId: tx.txId,
      candidateTxId: resolveTxHash(candidate), backend: context.provider.evaluatorName,
      expected: "script-rejected", actual: "script-rejected", contextValidated: true,
      unchanged: true, signed: false, submitted: false });
  }
  return { kind: "security-check", version: 1, runId: run.runId, invoiceKey: run.invoiceKey, results };
}
async function currentPredecessor(context: LifecycleContext, run: LifecycleRun, operation: Operation) {
  const entry = await context.registry.getEntry(run.invoiceKey);
  if (operation === "register") { requireThat(entry === null, "Invoice already exists."); return null; }
  const previous: Operation = operation === "amend" ? "register" : operation === "pledge" || operation === "cancel" ? (run.operations.amend?.status === "confirmed" ? "amend" : "register") : operation === "default" ? "pledge" : run.operations.default?.status === "confirmed" ? "default" : "pledge";
  if (operation === "pledge") requireThat(!run.operations.amend || run.operations.amend.status === "confirmed", "Unresolved amendment blocks pledge.");
  if (operation === "close") requireThat(!run.operations.default || run.operations.default.status === "confirmed", "Unresolved default blocks closure.");
  if (operation === "cancel") requireThat(!run.operations.amend || run.operations.amend.status === "confirmed", "Unresolved amendment blocks cancellation.");
  if (operation === "cancel") requireThat(!run.operations.pledge && !run.operations.default && !run.operations.close,
    "An existing financing or closure operation blocks cancellation.");
  requireThat(run.operations[previous]?.status === "confirmed" && run.verification[previous],
    `Verify ${previous} before ${operation}.`);
  requireThat(entry && entry.utxoRef === run.verification[previous]!.utxoRef &&
    encodeDatum(entry) === encodeDatum(lifecycleDatum(run, previous)), `${operation} predecessor is stale.`);
  return entry;
}
async function evaluatePlan(context: LifecycleContext, run: LifecycleRun, plan: LifecyclePlan, parameters: BuildParameters) {
  requireThat(context.provider.evaluatorName === "ogmios", "Lifecycle acceptance requires Ogmios.");
  const inputs = await lifecycleInputs(context.provider, plan.tx);
  const verification = validateLifecycleTx(run, plan, context.script, inputs, parameters);
  const result = await context.provider.evaluate(plan.tx.cbor, inputs);
  const redeemer = cst.deserializeTx(plan.tx.cbor).witnessSet().redeemers()!.values()[0];
  requireThat(result.length === 1 && result[0].tag === (plan.operation === "register" ? "MINT" : "SPEND") &&
    result[0].index === Number(redeemer.index()) && Number.isSafeInteger(result[0].budget.mem) &&
    Number.isSafeInteger(result[0].budget.steps) && result[0].budget.mem > 0 && result[0].budget.steps > 0 &&
    BigInt(result[0].budget.mem) <= redeemer.exUnits().mem() &&
    BigInt(result[0].budget.steps) <= redeemer.exUnits().steps(), "Exact body evaluation/budget mismatch.");
  return verification;
}
export async function planLifecycle(context: LifecycleContext, run: LifecycleRun, operation: Operation) {
  validateRun(run, context.script, context.checksum, context.providerName);
  const previous = run.operations[operation];
  requireThat(!previous || previous.status === "planned", "Attempted operations cannot be replanned.");
  const predecessor = await currentPredecessor(context, run, operation);
  const tx = operation === "register" ? await context.registry.register(lifecycleDatum(run, "register")) :
    operation === "amend" ? await context.registry.amend(run.invoiceKey, run.updatedCommitment) :
    operation === "pledge" ? await context.registry.pledge(run.invoiceKey, run.signers.lender) :
    operation === "default" ? await context.registry.markDefaulted(run.invoiceKey) :
    operation === "close" ? await context.registry.close(run.invoiceKey) : await context.registry.cancel(run.invoiceKey);
  const parameters = await context.provider.parameters();
  const plan: LifecyclePlan = { operation, tx, predecessor, parametersHash: lifecycleHash(parameters),
    planHash: "", status: "planned", history: [{ status: "planned", at: new Date().toISOString() }] };
  plan.planHash = planHash(run, plan);
  const verification = await evaluatePlan(context, run, plan, parameters);
  if (previous) run.superseded.push(previous);
  run.operations[operation] = plan;
  return verification;
}

/** Unsigned diagnostic candidate. It is never installed as an executable run operation. */
export async function competingPledge(context: LifecycleContext, run: LifecycleRun, alternateLender: string) {
  validateRun(run, context.script, context.checksum, context.providerName);
  requireThat(alternateLender !== run.signers.lender && /^[0-9a-f]{56}$/.test(alternateLender),
    "A distinct public lender identity is required.");
  const winningPlan = run.operations.pledge;
  requireThat(winningPlan?.status === "planned" && winningPlan.predecessor,
    "Prepare the primary pledge plan before its competitor.");
  const predecessor = await currentPredecessor(context, run, "pledge");
  requireThat(predecessor, "Missing authenticated Available predecessor.");
  requireThat(canonical(predecessor) === canonical(winningPlan.predecessor), "Primary pledge predecessor changed.");
  const tx = await context.registry.pledge(run.invoiceKey, alternateLender);
  const parameters = await context.provider.parameters();
  const diagnosticRun = { ...run, signers: { ...run.signers, lender: alternateLender } };
  const plan: LifecyclePlan = { operation: "pledge", tx, predecessor,
    parametersHash: lifecycleHash(parameters), planHash: "", status: "planned", history: [] };
  plan.planHash = planHash(diagnosticRun, plan);
  const inputs = await lifecycleInputs(context.provider, tx);
  const checked = validateLifecycleTx(diagnosticRun, plan, context.script, inputs, parameters);
  const results = await context.provider.evaluate(tx.cbor, inputs);
  const redeemer = cst.deserializeTx(tx.cbor).witnessSet().redeemers()?.values()[0];
  requireThat(context.provider.evaluatorName === "ogmios" && redeemer && results.length === 1 &&
    results[0].tag === "SPEND" && results[0].index === Number(redeemer.index()) &&
    BigInt(results[0].budget.mem) <= redeemer.exUnits().mem() &&
    BigInt(results[0].budget.steps) <= redeemer.exUnits().steps(), "Competing pledge evaluation failed.");
  requireThat(tx.txId !== winningPlan.tx.txId && predecessor.utxoRef === winningPlan.predecessor.utxoRef,
    "Pledge candidates must be distinct and share the registry predecessor.");
  return { kind: "pledge-contest" as const, version: 1 as const, runId: run.runId,
    invoiceKey: run.invoiceKey, predecessor: predecessor.utxoRef,
    winner: { txId: winningPlan.tx.txId, planHash: winningPlan.planHash, lender: run.signers.lender },
    competitor: { txId: tx.txId, planHash: plan.planHash, lender: alternateLender,
      cbor: tx.cbor, requiredSigners: tx.requiredSigners },
    evaluation: { tag: results[0].tag, index: results[0].index, budget: results[0].budget },
    checked, status: "unsigned" as const };
}

/** Read-only reconciliation of the exact losing body after normal winner confirmation. */
export async function verifyCompetingPledge(context: LifecycleContext, run: LifecycleRun,
  contest: Awaited<ReturnType<typeof competingPledge>>) {
  validateRun(run, context.script, context.checksum, context.providerName);
  requireThat(contest.kind === "pledge-contest" && contest.runId === run.runId &&
    contest.invoiceKey === run.invoiceKey && contest.status === "unsigned" &&
    contest.winner.txId === run.operations.pledge?.tx.txId &&
    contest.winner.planHash === run.operations.pledge?.planHash &&
    contest.predecessor === run.operations.pledge.predecessor?.utxoRef &&
    resolveTxHash(contest.competitor.cbor) === contest.competitor.txId,
    "Competing pledge artifact mismatch.");
  requireThat(run.operations.pledge.status === "confirmed" && run.verification.pledge,
    "Verify the winning pledge first.");
  requireThat((await context.provider.fetchTransaction?.(contest.competitor.txId)) === null,
    "Losing pledge unexpectedly indexed.");
  const current = await context.registry.getEntry(run.invoiceKey);
  requireThat(current?.state === "Pledged" && current.utxoRef === run.verification.pledge.utxoRef &&
    current.lender === run.signers.lender && current.utxoRef !== contest.predecessor,
    "Winning Pledged state is missing.");
  try {
    await lifecycleInputs(context.provider, { cbor: contest.competitor.cbor,
      txId: contest.competitor.txId, requiredSigners: contest.competitor.requiredSigners });
    throw new Error("Competing pledge predecessor unexpectedly remains spendable.");
  } catch (error) {
    requireThat(error instanceof Error && /stale or inconsistent/.test(error.message),
      "Competing pledge stale-input evidence unavailable.");
  }
  let secondPledgeRejected = false;
  try { await context.registry.pledge(run.invoiceKey, contest.competitor.lender); }
  catch (error) { if ((error as { code?: string }).code === "script-rejected") secondPledgeRejected = true; else throw error; }
  requireThat(secondPledgeRejected, "Second pledge was not rejected by evaluator.");
  const events = (await context.registry.listEvents()).filter(event => event.invoiceKey === run.invoiceKey);
  requireThat(events.length === 2 && events[0].kind === "registered" && events[1].kind === "pledged" &&
    events[0].txId === run.operations.register?.tx.txId && events[1].txId === contest.winner.txId &&
    events.every(event => event.txId !== contest.competitor.txId), "Competing pledge history mismatch.");
  return { winner: contest.winner.txId, loser: contest.competitor.txId, stale: true,
    secondPledgeEvaluation: "script-rejected", history: events.map(event => event.kind) };
}
export function authorizeLifecycle(run: LifecycleRun, operation: Operation, live: string | undefined,
  execute: boolean, approvedTx: string | undefined, approvedHash: string | undefined) {
  const plan = run.operations[operation];
  requireThat(plan && plan.operation === operation && plan.status === "planned" && live === "true" && execute &&
    approvedTx === plan.tx.txId && approvedHash === plan.planHash && planHash(run, plan) === plan.planHash,
  "Explicit operation-specific live approval is missing, mismatched or already used.");
  return plan;
}
export async function executeLifecycle(context: LifecycleContext, run: LifecycleRun, operation: Operation,
  approval: { live?: string; execute: boolean; txId?: string; hash?: string },
  getSigners: () => Promise<Signer[]>, persist: () => Promise<void>) {
  validateRun(run, context.script, context.checksum, context.providerName);
  const plan = authorizeLifecycle(run, operation, approval.live, approval.execute, approval.txId, approval.hash);
  requireThat(canonical(await currentPredecessor(context, run, operation)) === canonical(plan.predecessor), "Stale approved predecessor.");
  const parameters = await context.provider.parameters();
  requireThat(lifecycleHash(parameters) === plan.parametersHash, "Protocol changed: regenerate plan and approval.");
  requireThat(await context.provider.fetchTransaction?.(plan.tx.txId) === null, "Transaction already indexed or lookup unsupported.");
  await evaluatePlan(context, run, plan, parameters);
  const signers = await getSigners();
  const witnesses: string[] = [];
  for (const hash of plan.tx.requiredSigners) {
    const signer = signers.find(signer => signer.keyHash === hash);
    requireThat(signer, "Configured wallet does not match approved signer.");
    witnesses.push(await signer.sign(plan.tx));
  }
  const signed = assembleSignedTransaction(plan.tx, witnesses, parameters);
  requireThat(context.provider.submitTx, "Submission unsupported.");
  // From this durable intent onward no code path permits another attempt.
  plan.status = "intent"; plan.history.push({ status: plan.status, at: new Date().toISOString() });
  await persist();
  try {
    const txId = await context.provider.submitTx(signed, plan.tx.txId);
    requireThat(txId === plan.tx.txId, "Submission returned unexpected identity.");
    plan.status = "submitted";
  } catch {
    plan.status = "ambiguous";
  }
  plan.history.push({ status: plan.status, at: new Date().toISOString() });
  await persist();
  return { status: plan.status, txId: plan.tx.txId, next: "verify or status; never resubmit an ambiguous attempt" };
}

export async function verifyLifecycle(context: LifecycleContext, run: LifecycleRun, operation: Operation) {
  validateRun(run, context.script, context.checksum, context.providerName);
  const plan = run.operations[operation];
  requireThat(plan, "Operation has no plan.");
  const transaction = await context.provider.fetchTransaction?.(plan.tx.txId);
  if (!transaction) return { confirmed: false, status: plan.status, txId: plan.tx.txId };
  requireThat(transaction.validContract, "Indexed transaction is phase-2 invalid.");
  const io = await context.provider.fetchTransactionIO?.(plan.tx.txId);
  const cbor = await context.provider.fetchTransactionCbor?.(plan.tx.txId);
  requireThat(io && io.hash === plan.tx.txId && cbor && resolveTxHash(cbor) === plan.tx.txId &&
    transaction.txHash === plan.tx.txId && Number.isSafeInteger(transaction.slot) && transaction.slot >= 0,
  "Incomplete confirmed transaction evidence.");
  const parameters = await context.provider.parameters();
  // Successful transactions do not consume collateral; normal transaction IO
  // may omit it. Resolve its historical output without requiring it unspent now.
  const collateral: UTxO[] = [];
  for (const ref of cst.deserializeTx(plan.tx.cbor).body().toCore().collaterals ?? []) {
    const rows = (await context.provider.fetchUTxOs(String(ref.txId), ref.index))
      .filter(row => row.input.txHash === ref.txId && row.input.outputIndex === ref.index);
    requireThat(rows.length === 1, "Missing confirmed collateral evidence.");
    collateral.push(rows[0]);
  }
  const metrics = validateLifecycleTx(run, plan, context.script, [...io.inputs, ...collateral], parameters);
  requireThat(operation === "register" || io.inputs.some(input => !input.collateral && !input.reference &&
    utxoRef(input) === plan.predecessor?.utxoRef), "Confirmed amendment did not consume predecessor.");
  const expectedRef = plan.tx.txId + "#" + metrics.outputIndex;
  const current = await context.registry.getEntry(run.invoiceKey);
  requireThat(current && current.utxoRef === expectedRef &&
    encodeDatum(current) === encodeDatum(lifecycleDatum(run, operation)), "Confirmed current state mismatch.");
  const matching = io.outputs.filter(output => !output.collateral && output.output.address === context.script.address);
  const approvedOutput = decodeCstOutput(cst.deserializeTx(plan.tx.cbor).body().outputs()[metrics.outputIndex],
    parameters.protocol.coinsPerUtxoSize);
  const approvedUtxo: UTxO = { input: { txHash: plan.tx.txId, outputIndex: metrics.outputIndex },
    output: { address: approvedOutput.address, plutusData: approvedOutput.inlineDatum,
      amount: approvedOutput.assets.map(({ unit, quantity }) => ({ unit, quantity })) } };
  requireThat(matching.length === 1 && utxoRef(matching[0]) === expectedRef &&
    valueFingerprint(matching[0]) === valueFingerprint(approvedUtxo) &&
    authenticateRecord(context.script, matching[0])?.datum.commitment === current.commitment, "Confirmed successor mismatch.");
  const events = (await context.registry.listEvents()).filter(event => event.invoiceKey === run.invoiceKey);
  const sequence: Operation[] = ["register", "amend", "pledge", "default", "close", "cancel"];
  const operations = sequence.filter(op => run.operations[op] && sequence.indexOf(op) <= sequence.indexOf(operation));
  requireThat(events.length === operations.length, "Unexpected lifecycle history.");
  for (let index = 0; index < operations.length; index++) {
    const op = operations[index], event = events[index], expectedPlan = run.operations[op]!;
    const eventKind = ({ register: "registered", amend: "amended", pledge: "pledged", default: "defaulted", close: "closed", cancel: "cancelled" } as const)[op];
    requireThat(event.kind === eventKind &&
      event.txId === expectedPlan.tx.txId && encodeDatum(event.entry) === encodeDatum(lifecycleDatum(run, op)) &&
      event.slot === (op === operation ? transaction.slot : expectedPlan.slot) &&
      (index === 0 || event.slot >= events[index - 1].slot), "Lifecycle event identity/order/datum mismatch.");
  }
  const cursor = (await context.registry.listEvents(events[0].slot)).filter(event => event.invoiceKey === run.invoiceKey);
  requireThat(canonical(cursor) === canonical(events.filter(event => event.slot > events[0].slot)), "Exclusive lifecycle cursor mismatch.");
  plan.status = "confirmed"; plan.slot = transaction.slot;
  plan.history.push({ status: "confirmed", at: new Date().toISOString() });
  run.expected = { state: current.state as LifecycleRun["expected"]["state"], version: current.version, utxoRef: current.utxoRef };
  run.verification[operation] = { slot: transaction.slot, utxoRef: current.utxoRef, events: events.map(event => event.kind) };
  return { confirmed: true, ...run.verification[operation] };
}
