import assert from "node:assert/strict";
import { cst } from "@meshsdk/core";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBlueprint } from "./blueprint.js";

const source = new URL("../../../contracts/cardano/plutus.json", import.meta.url);

test("loads the reviewed V3 script and enterprise address", () => {
  const script = loadBlueprint();
  assert.equal(script.policyId, "a0e5aa37dedff28124083196c03f060731bffab473ba1827febad78c");
  assert.equal(cst.deserializePlutusScript(script.code, "V3").hash().toString(), script.policyId);
  assert.ok(script.address.startsWith("addr_test1w"));
});

test("missing and inconsistent blueprints fail closed", () => {
  const blueprint = JSON.parse(readFileSync(source, "utf8"));
  for (const mutate of [
    (copy: typeof blueprint) => { copy.preamble.plutusVersion = "v2"; },
    (copy: typeof blueprint) => { copy.validators[0].hash = "00".repeat(28); },
    (copy: typeof blueprint) => { copy.validators[1].parameters = ["unexpected"]; },
    (copy: typeof blueprint) => { copy.validators.splice(2); },
  ]) {
    const copy = structuredClone(blueprint);
    mutate(copy);
    const filename = join(tmpdir(), `invoice-blueprint-${crypto.randomUUID()}.json`);
    writeFileSync(filename, JSON.stringify(copy));
    assert.throws(() => loadBlueprint(new URL(`file://${filename}`)), { code: "provider-unavailable" });
  }
  assert.throws(() => loadBlueprint(new URL("file:///tmp/no-invoice-registry-blueprint.json")), { code: "provider-unavailable" });
});
