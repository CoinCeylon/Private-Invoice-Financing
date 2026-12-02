import { readFileSync } from "node:fs";
import { applyCborEncoding, deserializeAddress, resolveScriptHash, serializePlutusScript } from "@meshsdk/core";
import { RegistryError } from "@invoice-veil/shared";

const reviewedHash = "a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c";
const titles = ["mint", "spend", "else"].map(purpose => "registry.invoice_registry." + purpose);
const sourceLocation = new URL("../../../contracts/cardano/plutus.json", import.meta.url);
const builtLocation = new URL("./plutus.json", import.meta.url);

export interface RegistryScript {
  policyId: string;
  address: string;
  code: string;
}

export function loadBlueprint(
  location = import.meta.url.endsWith(".ts") ? sourceLocation : builtLocation,
): RegistryScript {
  try {
    const blueprint = JSON.parse(readFileSync(location, "utf8"));
    if (blueprint.preamble?.plutusVersion !== "v3" || !Array.isArray(blueprint.validators)) {
      throw new Error("Expected Plutus V3");
    }
    const handlers = titles.map(title => {
      const matching = blueprint.validators.filter((v: { title: string }) => v.title === title);
      if (matching.length !== 1) throw new Error("Missing or ambiguous purpose");
      return matching[0];
    });
    const raw = handlers[0].compiledCode;
    if (typeof raw !== "string" || !/^(?:[0-9a-f]{2})+$/.test(raw) ||
        handlers.some(v => v.compiledCode !== raw || v.hash !== reviewedHash ||
          (v.parameters !== undefined && (!Array.isArray(v.parameters) || v.parameters.length !== 0)))) {
      throw new Error("Inconsistent validators");
    }
    // The Aiken envelope is the ledger script bytes. Mesh's V3 decoder
    // expects one additional CBOR byte-string envelope.
    const code = applyCborEncoding(raw);
    const policyId = resolveScriptHash(code, "V3");
    const { address } = serializePlutusScript({ code, version: "V3" }, undefined, 0);
    if (policyId !== reviewedHash || !address.startsWith("addr_test1") ||
        deserializeAddress(address).scriptHash !== policyId) {
      throw new Error("Unexpected script identity");
    }
    return { policyId, address, code };
  } catch {
    throw new RegistryError("provider-unavailable", "The reviewed Cardano registry blueprint could not be loaded.");
  }
}
