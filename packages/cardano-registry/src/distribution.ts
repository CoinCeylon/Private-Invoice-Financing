import { MeshTxBuilder, cst, getOutputMinLovelace, resolveTxHash } from "@meshsdk/core";
import type { UTxO } from "@meshsdk/core";
import { RegistryError } from "@invoice-veil/shared";
import type { UnsignedTx } from "@invoice-veil/shared";
import type { BuildParameters } from "./provider.js";

export const DEFAULT_DISTRIBUTION = {
  supplierFunding: 90_000_000n,
  supplierCollateral: 10_000_000n,
  lenderFunding: 90_000_000n,
  lenderCollateral: 10_000_000n,
  buyerCollateral: 10_000_000n,
} as const;

export interface DistributionAddresses {
  buyer: string;
  buyerKeyHash: string;
  supplier: string;
  lender: string;
}

export interface DistributionPlan extends UnsignedTx {
  fee: bigint;
  selectedInputs: string[];
  outputs: { role: string; address: string; lovelace: bigint }[];
  buyerChange: bigint;
}

const ada = (utxo: UTxO) => BigInt(utxo.output.amount.find(asset => asset.unit === "lovelace")?.quantity ?? "0");
const ref = (utxo: UTxO) => `${utxo.input.txHash}#${utxo.input.outputIndex}`;

function maxFee(parameters: BuildParameters["protocol"]): bigint {
  return BigInt(parameters.minFeeA) * BigInt(parameters.maxTxSize) + BigInt(parameters.minFeeB) +
    BigInt(Math.ceil(Number(parameters.maxTxExMem) * parameters.priceMem + Number(parameters.maxTxExSteps) * parameters.priceStep));
}

export function selectDistributionInputs(utxos: UTxO[], buyer: string): UTxO[] {
  const candidates = utxos.filter(utxo => utxo.output.address === buyer &&
    !utxo.output.scriptHash && !utxo.output.scriptRef &&
    utxo.output.amount.every(asset => asset.unit === "lovelace") && ada(utxo) > 0n);
  const seen = new Set<string>();
  for (const utxo of candidates) {
    if (seen.has(ref(utxo))) throw new RegistryError("provider-unavailable", "Duplicate buyer funding output.");
    seen.add(ref(utxo));
  }
  return candidates.sort((a, b) => ada(a) > ada(b) ? -1 : ada(a) < ada(b) ? 1 : ref(a).localeCompare(ref(b)));
}

export async function buildDistribution(
  parameters: BuildParameters, addresses: DistributionAddresses, walletUtxos: UTxO[],
): Promise<DistributionPlan> {
  if (new Set([addresses.buyer, addresses.supplier, addresses.lender]).size !== 3 ||
      [addresses.buyer, addresses.supplier, addresses.lender].some(address => !address.startsWith("addr_test1")) ||
      !/^[0-9a-f]{56}$/.test(addresses.buyerKeyHash)) {
    throw new RegistryError("submit-failed", "Buyer, supplier and lender must be distinct Preprod addresses.");
  }
  const { protocol, costModels } = parameters;
  const allocation = DEFAULT_DISTRIBUTION;
  const minCollateral = (maxFee(protocol) * BigInt(protocol.collateralPercent) + 99n) / 100n;
  if (allocation.buyerCollateral < minCollateral) {
    throw new RegistryError("insufficient-funds", "The default buyer collateral is below the current protocol minimum.");
  }
  const outputs = [
    { role: "supplier-funding", address: addresses.supplier, lovelace: allocation.supplierFunding },
    { role: "supplier-collateral", address: addresses.supplier, lovelace: allocation.supplierCollateral },
    { role: "lender-funding", address: addresses.lender, lovelace: allocation.lenderFunding },
    { role: "lender-collateral", address: addresses.lender, lovelace: allocation.lenderCollateral },
    { role: "buyer-collateral", address: addresses.buyer, lovelace: allocation.buyerCollateral },
  ];
  for (const output of outputs) {
    const minimum = BigInt(getOutputMinLovelace({ address: output.address,
      amount: [{ unit: "lovelace", quantity: output.lovelace.toString() }] }, protocol.coinsPerUtxoSize));
    if (output.lovelace < minimum) throw new RegistryError("insufficient-funds", `${output.role} is below minimum ADA.`);
  }
  const inputs = selectDistributionInputs(walletUtxos, addresses.buyer);
  if (inputs.length === 0 || inputs.reduce((sum, input) => sum + ada(input), 0n) <
      outputs.reduce((sum, output) => sum + output.lovelace, 0n) + minCollateral) {
    throw new RegistryError("insufficient-funds", "Buyer ADA-only funding is insufficient for distribution.");
  }
  const builder = new MeshTxBuilder({ params: protocol }).setNetwork(costModels);
  for (const output of outputs) builder.txOut(output.address, [{ unit: "lovelace", quantity: output.lovelace.toString() }]);
  builder.selectUtxosFrom(inputs).requiredSignerHash(addresses.buyerKeyHash).changeAddress(addresses.buyer);
  const cbor = await builder.complete();
  const decoded = cst.deserializeTx(cbor);
  const fee = BigInt(decoded.body().fee().toString());
  const minimumFee = BigInt(protocol.minFeeA) * BigInt(Buffer.from(cbor, "hex").length) + BigInt(protocol.minFeeB);
  if (Buffer.from(cbor, "hex").length > protocol.maxTxSize || fee < minimumFee) {
    throw new RegistryError("submit-failed", "The distribution transaction exceeds protocol limits.");
  }
  const totalInput = inputs.reduce((sum, input) => sum + ada(input), 0n);
  const totalOutput = outputs.reduce((sum, output) => sum + output.lovelace, 0n);
  const buyerChange = totalInput - totalOutput - fee;
  if (buyerChange < 0n) throw new RegistryError("insufficient-funds", "Buyer change is negative after fees.");
  return { cbor, txId: resolveTxHash(cbor), requiredSigners: [addresses.buyerKeyHash], fee,
    selectedInputs: inputs.map(ref), outputs, buyerChange };
}
