import { RegistryError } from "@invoice-veil/shared";
import type { Action, Protocol, UTxO } from "@meshsdk/core";

export interface BuildParameters {
  protocol: Partial<Protocol> & Pick<Protocol, "minFeeA" | "minFeeB" | "priceMem" | "priceStep" |
    "coinsPerUtxoSize" | "collateralPercent" | "maxCollateralInputs" | "maxTxSize" |
    "maxValSize" | "maxTxExMem" | "maxTxExSteps">;
  costModels: number[][];
}

export interface RegistryProvider {
  fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]>;
  fetchUTxOs(txHash: string, outputIndex: number): Promise<UTxO[]>;
  parameters(): Promise<BuildParameters>;
  evaluate(cbor: string, inputs: UTxO[]): Promise<Omit<Action, "data">[]>;
}

type BlockfrostOutput = {
  tx_hash: string;
  output_index: number;
  address: string;
  amount: UTxO["output"]["amount"];
  inline_datum: string | null;
  data_hash: string | null;
  reference_script_hash: string | null;
};

function utxo(row: BlockfrostOutput): UTxO {
  return {
    input: { txHash: row.tx_hash, outputIndex: row.output_index },
    output: {
      address: row.address, amount: row.amount,
      plutusData: row.inline_datum ?? undefined,
      dataHash: row.data_hash ?? undefined,
      // Builders avoid funding outputs that carry reference scripts.
      scriptHash: row.reference_script_hash ?? undefined,
    },
  };
}

/**
 * Blockfrost transport for Mesh. Mesh 1.9.1's address-query adapter converts
 * every error to an empty array, which is unsafe for registration pre-checks.
 */
export function blockfrostProvider(projectId: string): RegistryProvider {
  const base = "https://cardano-preprod.blockfrost.io/api/v0/";
  async function request(path: string, body?: object, allowMissing = false): Promise<unknown> {
    try {
      const response = await fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { project_id: projectId, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
        redirect: "error",
      });
      if (allowMissing && response.status === 404) return null;
      if (!response.ok) throw new Error("Blockfrost request rejected");
      return await response.json();
    } catch {
      throw new RegistryError("provider-unavailable", "The Cardano Preprod provider request failed.");
    }
  }

  return {
    async fetchAddressUTxOs(address, asset) {
      const results: UTxO[] = [];
      const path = `addresses/${address}/utxos${asset ? "/" + asset : ""}`;
      for (let page = 1; ; page++) {
        const data = await request(`${path}?count=100&page=${page}`, undefined, page === 1);
        if (data === null) return [];
        if (!Array.isArray(data)) throw new RegistryError("provider-unavailable", "Invalid UTxO response.");
        results.push(...data.map(utxo));
        if (data.length < 100) return results;
      }
    },
    async fetchUTxOs(txHash, outputIndex) {
      const data = await request(`txs/${txHash}/utxos`, undefined, true) as { outputs: BlockfrostOutput[] } | null;
      if (data === null) return [];
      if (!Array.isArray(data.outputs)) throw new RegistryError("provider-unavailable", "Invalid transaction outputs response.");
      return data.outputs.filter(row => row.output_index === outputIndex).map(row => utxo({ ...row, tx_hash: txHash }));
    },
    async parameters() {
      const data = await request("epochs/latest/parameters") as Record<string, unknown>;
      const models = data.cost_models_raw as Record<string, number[]> | undefined;
      return {
        protocol: {
          minFeeA: Number(data.min_fee_a), minFeeB: Number(data.min_fee_b),
          priceMem: Number(data.price_mem), priceStep: Number(data.price_step),
          coinsPerUtxoSize: Number(data.coins_per_utxo_size),
          maxTxSize: Number(data.max_tx_size), maxValSize: Number(data.max_val_size),
          collateralPercent: Number(data.collateral_percent),
          maxCollateralInputs: Number(data.max_collateral_inputs),
          maxTxExMem: String(data.max_tx_ex_mem), maxTxExSteps: String(data.max_tx_ex_steps),
        },
        costModels: [models?.PlutusV1 ?? [], models?.PlutusV2 ?? [], models?.PlutusV3 ?? []],
      };
    },
    async evaluate(cbor) {
      const data = await request("utils/txs/evaluate/utxos", { cbor, additionalUtxoSet: [] }) as {
        result?: {
          EvaluationResult?: Record<string, { memory: number; steps: number }>;
          EvaluationFailure?: Record<string, unknown>;
        };
      };
      if (data.result?.EvaluationFailure && "ScriptFailures" in data.result.EvaluationFailure) {
        throw new RegistryError("script-rejected", "The registry validator rejected this transaction.");
      }
      if (data.result?.EvaluationFailure && "UnknownInputs" in data.result.EvaluationFailure) {
        throw new RegistryError("not-found", "A transaction input is no longer available.");
      }
      if (!data.result?.EvaluationResult) {
        throw new RegistryError("provider-unavailable", "The provider did not return usable evaluation results.");
      }
      return Object.entries(data.result.EvaluationResult).map(([pointer, budget]) => {
        const match = /^(spend|mint):(\d+)$/.exec(pointer);
        if (!match) throw new RegistryError("provider-unavailable", "Unexpected evaluator redeemer pointer.");
        return { tag: match[1] === "spend" ? "SPEND" : "MINT", index: Number(match[2]),
          budget: { mem: budget.memory, steps: budget.steps } };
      });
    },
  };
}
