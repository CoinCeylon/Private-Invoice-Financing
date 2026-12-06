import { getOutputMinLovelace } from "@meshsdk/core";

export type CanonicalPurpose = "spend" | "mint";

export interface CanonicalRedeemer {
  purpose: unknown;
  index: string;
  memory: string;
  steps: string;
}

export function normalizeRedeemerPurpose(value: unknown): CanonicalPurpose {
  if (value === 0 || value === "0" || value === "spend" || value === "SPEND" || value === "Spend") return "spend";
  if (value === 1 || value === "1" || value === "mint" || value === "MINT" || value === "Mint") return "mint";
  throw new Error("Unsupported redeemer purpose.");
}

export function compareRedeemerBudgets(encoded: CanonicalRedeemer[], evaluated: CanonicalRedeemer[]) {
  const canonical = (item: CanonicalRedeemer): CanonicalRedeemer => ({ ...item, purpose: normalizeRedeemerPurpose(item.purpose) });
  const canonicalEncoded = encoded.map(canonical);
  const canonicalEvaluated = evaluated.map(canonical);
  const key = (item: CanonicalRedeemer) => `${item.purpose}:${item.index}`;
  const encodedKeys = canonicalEncoded.map(key);
  const evaluatedKeys = canonicalEvaluated.map(key);
  const unique = (values: string[]) => new Set(values).size === values.length;
  const sameInteger = (left: string, right: string) => {
    try { return BigInt(left) === BigInt(right); } catch { return false; }
  };
  const matches = encoded.length === evaluated.length && unique(encodedKeys) && unique(evaluatedKeys) &&
    canonicalEncoded.every(item => canonicalEvaluated.some(candidate => key(candidate) === key(item) &&
      sameInteger(candidate.memory, item.memory) && sameInteger(candidate.steps, item.steps)));
  return { matches, encodedKeys, evaluatedKeys };
}

export interface DecodedOutputValue {
  address: string;
  assets: Array<{ unit: string; policyId?: string; assetName?: string; quantity: string }>;
  inlineDatum?: string;
  serializedSize: number;
  actualLovelace: string;
  minimumLovelace: string;
  difference: string;
}

export function decodeCstOutput(output: unknown, coinsPerUtxoSize: number): DecodedOutputValue {
  const value = output as {
    toCore(): { address: string };
    amount(): { toCore(): { coins: bigint; assets?: Map<string, bigint> } };
    toCbor(): { toString(): string };
    datum?: () => { asInlineData?: () => { toCbor?: () => { toString(): string } } } | undefined;
  };
  const core = value.toCore();
  const decoded = value.amount().toCore();
  const assets: DecodedOutputValue["assets"] = [{ unit: "lovelace", quantity: decoded.coins.toString() }];
  for (const [unitValue, quantity] of decoded.assets ?? []) {
    const unit = String(unitValue);
    assets.push({ unit, policyId: unit.slice(0, 56), assetName: unit.slice(56), quantity: quantity.toString() });
  }
  const inlineDatum = value.datum?.()?.asInlineData?.()?.toCbor?.()?.toString();
  const amount = assets.map(asset => ({ unit: asset.unit, quantity: asset.quantity }));
  const minimumLovelace = BigInt(getOutputMinLovelace({
    address: core.address,
    amount,
    ...(inlineDatum ? { datum: { type: "Inline", data: { content: inlineDatum, type: "CBOR" } } } : {}),
  }, coinsPerUtxoSize));
  const actualLovelace = decoded.coins;
  return {
    address: core.address,
    assets,
    ...(inlineDatum ? { inlineDatum } : {}),
    serializedSize: value.toCbor().toString().length / 2,
    actualLovelace: actualLovelace.toString(),
    minimumLovelace: minimumLovelace.toString(),
    difference: (actualLovelace - minimumLovelace).toString(),
  };
}
